// Пост-проверка записи: диагностики после `write_file`/`edit_file`, прогрев в
// фоне. Вынесено из `module.ts` (правило 6 AGENTS): это отдельный шов, а модуль
// держал на себе и тул, и хук, и состояние пула.
import { existsSync } from "fs";
import { resolve } from "path";
import type { ToolCall, ToolContext, ToolResult } from "../../tools/types";
import type { CheckResult, LspClient } from "./client";
import { serverKeyFor } from "./client";
import type { LspClientLogger } from "./client-logger";
import { getServerForFile } from "./config";
import { findProjectRoot } from "./project-root";
import type { LspHealth } from "./health";
import type { LspConfig } from "./types";
import { isErrorDiagnostic, isWarningDiagnostic } from "./types";
import { formatOneFileDiagnostics } from "./check-report";
import { t } from "../../i18n/index";
import { errMsg } from "../../utils";
import { classifyErrors } from "./error-classification";
import { draftContent } from "./draft-content";
import { warmInBackground, type CheckTarget } from "./warm-target";
import { freshHardErrors } from "./write-check-baseline";

/**
 * Бюджет пост-проверки записи. Проверка best-effort: 30-секундный таймаут
 * сервера держал `write_file` полминуты, когда файл вне tsconfig проекта
 * (наблюдалось вживую: write 30.0 с). Тёплый сервер отвечает за миллисекунды.
 */
export const WRITE_CHECK_TIMEOUT_MS = 4000;

/** Всё, что нужно пост-проверке (модуль отдаёт свои инстансы). */
export interface WriteCheckDeps {
  config: LspConfig;
  client: LspClient;
  health: LspHealth;
  logger: LspClientLogger | null;
  /** Структурный лог модуля (app.jsonl, уровень info). */
  log(event: string, meta?: Record<string, unknown>): void;
  /**
   * Файл существовал до записи (`true`/`false`) — чтобы после успешного
   * write_file отправить серверу Created, а не Changed.
   */
  existedBefore?: Map<string, boolean>;
}

/**
 * Pre-write gate: check the DRAFT through a warm LSP before the file changes.
 * Returns a block message for `onBeforeTool`, or null to allow the write.
 * Cold servers are warmed in the background and the write is allowed (fail-open,
 * same rule as the post-write check: a 30 s cold start must not block a turn).
 */
export async function runPreWriteCheck(
  deps: WriteCheckDeps,
  ctx: ToolContext,
  call: ToolCall,
): Promise<string | null> {
  if (!deps.config.enabled) return null;
  if (call.name !== "write_file" && call.name !== "edit_file") return null;
  const filePath = String(call.arguments.path ?? "");
  if (!filePath) return null;
  const fullPath = resolve(ctx.baseDir, filePath);
  // Снимок до записи: после неё файл уже существует, и Created не отличить
  // от Changed. Нужен для `workspace/didChangeWatchedFiles` в post-check.
  deps.existedBefore?.set(fullPath, existsSync(fullPath));
  const serverConfig = getServerForFile(fullPath, deps.config);
  if (!serverConfig) return null;
  const key = serverKeyFor(serverConfig);
  if (deps.health.isDisabled(key)) return null;
  const projectRoot = findProjectRoot(fullPath, ctx.baseDir, serverConfig.workspaceMarkers ?? []);
  const target: CheckTarget = { fullPath, serverConfig, key, projectRoot };
  if (!deps.client.isWarm(serverConfig, projectRoot)) {
    warmInBackground(deps, target);
    return null;
  }
  const draft = draftContent(call, fullPath);
  if (draft === null) return null;
  const started = Date.now();
  try {
    const check = await deps.client.checkContent(
      fullPath,
      draft,
      serverConfig,
      projectRoot,
      WRITE_CHECK_TIMEOUT_MS,
    );
    deps.health.reset(key);
    const errors = check.diagnostics.filter(isErrorDiagnostic);
    const classified = classifyErrors(errors, fullPath, projectRoot);
    deps.log(
      `LSP pre-write check: ${fullPath} in ${Date.now() - started}ms (${errors.length} error(s)` +
        `${classified.alias.length > 0 ? `, ${classified.alias.length} unverified` : ""}` +
        `${classified.derived.length > 0 ? `, ${classified.derived.length} derived-unverified` : ""}` +
        `${classified.staleImport.length > 0 ? `, ${classified.staleImport.length} stale-import` : ""})`,
      { op: "pre_write_check", server: key, file: fullPath, durMs: Date.now() - started, errors: errors.length },
    );
    // INV-15: «сервер промолчал» — не «чисто». Fail-open остаётся, но факт
    // неокончательной проверки обязан попасть в лог, иначе поломка неотличима
    // от успеха.
    if (check.inconclusive) {
      deps.log(`LSP pre-write check inconclusive: ${fullPath} — server did not answer in time`, {
        op: "pre_write_check_inconclusive",
        server: key,
        file: fullPath,
      });
    }
    if (classified.hard.length === 0) return null;
    const fresh = await freshHardErrors(
      deps,
      fullPath,
      ctx.baseDir,
      serverConfig,
      projectRoot,
      classified.hard,
      WRITE_CHECK_TIMEOUT_MS,
    );
    if (fresh === null) return null;
    return t("lsp.draft_blocked", {
      path: filePath,
      problems: formatOneFileDiagnostics(fresh, fullPath),
    });
  } catch (e) {
    deps.health.warn(deps.logger, fullPath, errMsg(e));
    deps.log(`LSP pre-write check failed: ${fullPath} - ${errMsg(e)}`, {
      op: "pre_write_check_failed",
      server: key,
      file: fullPath,
      error: errMsg(e),
    });
    return null;
  }
}

/** Пост-проверка после write/edit: только поддержанные файлы, best-effort. */
export async function runWriteCheck(
  deps: WriteCheckDeps,
  ctx: ToolContext,
  call: ToolCall,
  result: ToolResult,
): Promise<void> {
  notifyWrittenFile(deps, ctx, call, result);
  const target = resolveCheckTarget(deps, ctx, call, result);
  if (!target) return;
  // Холодный сервер НЕ должен блокировать запись: npx-докачка language server
  // занимала 30 с на первую запись (наблюдалось вживую: write 31.5 с).
  // Прогреваем в фоне, проверяем на тёплом соединении (аудит §8.2).
  if (!deps.client.isWarm(target.serverConfig, target.projectRoot)) {
    warmInBackground(deps, target);
    return;
  }
  const started = Date.now();
  try {
    const check = await deps.client.checkFile(
      target.fullPath,
      ctx.baseDir,
      target.serverConfig,
      target.projectRoot,
      WRITE_CHECK_TIMEOUT_MS,
    );
    deps.health.reset(target.key);
    const classified = classifyErrors(
      check.diagnostics.filter(isErrorDiagnostic),
      target.fullPath,
      target.projectRoot,
    );
    const errors = classified.hard.length;
    const warnings = check.diagnostics.filter(isWarningDiagnostic).length;
    deps.log(
      `LSP write check: ${target.fullPath} in ${Date.now() - started}ms ` +
        `(${errors} error(s), ${warnings} warning(s)` +
        `${classified.unverified.length > 0 ? `, ${classified.unverified.length} unverified` : ""}` +
        `${check.unverified ? ", provisional" : ""}` +
        `${check.inconclusive ? ", inconclusive" : ""})`,
      {
        op: "write_check",
        server: target.key,
        file: target.fullPath,
        durMs: Date.now() - started,
        errors,
        warnings,
        unverified: classified.unverified.length,
        provisional: check.unverified === true,
        inconclusive: check.inconclusive,
      },
    );
    appendDiagnostics(result, check, target.fullPath, target.projectRoot);
  } catch (e) {
    const msg = errMsg(e);
    deps.health.warn(deps.logger, target.fullPath, msg);
    const failure = deps.health.recordFailure(target.key, target.serverConfig, msg);
    deps.log(
      `LSP write check failed: ${target.fullPath} in ${Date.now() - started}ms — ${msg}` +
        (failure.blocked ? ` (next attempt in ${Math.ceil(failure.retryInMs / 1000)}s)` : ""),
      {
        op: "write_check_failed",
        server: target.key,
        file: target.fullPath,
        durMs: Date.now() - started,
        blocked: failure.blocked,
        retryInMs: failure.retryInMs,
        error: msg,
      },
    );
    result.output += failure.blocked
      ? `\n\n[LSP check failed: ${failure.text}\n${t("lsp.blocked_retry", { sec: String(Math.ceil(failure.retryInMs / 1000)) })}]`
      : `\n\n[LSP check failed]: ${failure.text}`;
  }
}

/**
 * Сообщить тёплым серверам о записанном файле. Без watched-события новый модуль
 * для резолва не существует: следующий pre-write даст ложный «Import ... could
 * not be resolved» (наблюдалось: рефакторинг users.py/base.py в ses_mx546vt5).
 */
function notifyWrittenFile(
  deps: WriteCheckDeps,
  ctx: ToolContext,
  call: ToolCall,
  result: ToolResult,
): void {
  if (call.name !== "write_file" && call.name !== "edit_file") return;
  const filePath = String(call.arguments.path ?? "");
  if (!filePath) return;
  const fullPath = resolve(ctx.baseDir, filePath);
  const existed = deps.existedBefore?.get(fullPath);
  deps.existedBefore?.delete(fullPath);
  if (!result.success || !deps.config.enabled) return;
  if (typeof deps.client.notifyWatchedFile !== "function") return;
  // write_file в новый файл — Created, всё остальное — Changed.
  deps.client.notifyWatchedFile(fullPath, call.name === "write_file" && existed === false ? 1 : 2);
}

/** Файл и сервер для пост-проверки; null — проверять нечего. */
function resolveCheckTarget(
  deps: WriteCheckDeps,
  ctx: ToolContext,
  call: ToolCall,
  result: ToolResult,
): CheckTarget | null {
  if (!deps.config.enabled || !result.success) return null;
  if (call.name !== "write_file" && call.name !== "edit_file") return null;
  const filePath = String(call.arguments.path ?? "");
  if (!filePath) return null;
  const fullPath = resolve(ctx.baseDir, filePath);
  if (!existsSync(fullPath)) return null;
  const serverConfig = getServerForFile(fullPath, deps.config);
  if (!serverConfig) return null;
  const key = serverKeyFor(serverConfig);
  if (deps.health.isDisabled(key)) return null;
  const projectRoot = findProjectRoot(fullPath, ctx.baseDir, serverConfig.workspaceMarkers ?? []);
  return { fullPath, serverConfig, key, projectRoot };
}

/**
 * Дописать диагностики к выводу тула. Достоверные ошибки идут как `[LSP errors]`,
 * ошибки холодного индекса / versionless-пуша — отдельной помеченной секцией:
 * модель видит сигнал, но не принимает его за подтверждённый вердикт.
 */
function appendDiagnostics(
  result: ToolResult,
  check: CheckResult,
  fullPath: string,
  projectRoot: string,
): void {
  const classified = classifyErrors(
    check.diagnostics.filter(isErrorDiagnostic),
    fullPath,
    projectRoot,
  );
  const warnings = check.diagnostics.filter(isWarningDiagnostic);
  // Versionless-пуш не даёт гарантии полноты набора (issue #983): все его
  // ошибки, включая «жёсткие», показываем как неподтверждённые.
  const provisional = check.unverified === true;
  const hard = provisional ? [] : classified.hard;
  const unverified = provisional
    ? [...new Set([...classified.unverified, ...classified.hard])]
    : classified.unverified;
  if (hard.length > 0) {
    result.output += `\n\n[LSP errors]:\n${formatOneFileDiagnostics(hard, fullPath)}`;
  }
  if (unverified.length > 0) {
    result.output +=
      `\n\n[LSP errors: ${unverified.length} unverified — alias/index lag or provisional push]:\n` +
      formatOneFileDiagnostics(unverified, fullPath);
  }
  if (warnings.length > 0) {
    result.output += `\n\n[LSP warnings]:\n${formatOneFileDiagnostics(warnings, fullPath)}`;
  }
  if (check.inconclusive && hard.length === 0 && unverified.length === 0 && warnings.length === 0) {
    result.output += t("lsp.check_inconclusive");
  }
}
