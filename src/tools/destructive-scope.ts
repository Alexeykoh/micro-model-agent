/**
 * Scope для destructive-тулов (`delete_file`/`move_file`): путь должен быть
 * назван пользователем в текущем ходе, одобрен `approve` или создан/изменён
 * самим агентом в этом ходе. Иначе один ответ на `question` («убери мусор»)
 * превращается в удаление произвольных файлов (ses_mxa6ettj_…).
 *
 * Гейт стоит в `ToolExecutor.execute` ДО хендлера — единственная точка
 * enforcement (INV-9/10). Скоуп сбрасывается на каждом ходу.
 */
import { resolve } from "path";
import type { ToolContext, ToolCall, ToolResult } from "./types";
import type { RegisteredTool } from "./registry";
import { safeResolvePath } from "./path-utils";
import { logSecurityBlock } from "../modules/security/audit-log";
import { extractFileLikeTokens, stripUrls } from "../core/hallucination/js-identifiers";
import { t } from "../i18n/index";

/** Имена путей текущего хода: названные пользователем и тронутые агентом. */
export interface DestructiveScope {
  named: Set<string>;
  touched: Set<string>;
}

/** Тулы, которые удаляют/перемещают данные; только они проходят гейт. */
const DESTRUCTIVE_TOOLS = new Set(["delete_file", "move_file"]);

/** Тулы, успешное исполнение которых добавляет путь в `touched`. */
const TOUCHED_TOOLS = new Set([
  "write_file",
  "append_file",
  "edit_file",
  "patch_file",
  "create_dir",
  "move_file",
]);

/** Нормализация пути для сравнения: абсолютный, без `..`, lowercase на Windows. */
export function normalizeDestructivePath(baseDir: string, path: string): string {
  const abs = safeResolvePath(baseDir, path);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** `abs` равен `root` или лежит внутри него (папка открывает своё содержимое). */
function isWithin(abs: string, root: string): boolean {
  if (abs === root) return true;
  const sep = process.platform === "win32" ? "\\" : "/";
  return abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** Дедуплицированные пути из свободного текста: file-like + кавычки/бэктики. */
export function extractDestructivePaths(text: string): string[] {
  const cleaned = stripUrls(text);
  const out = new Set(extractFileLikeTokens(cleaned));
  // Пути-каталоги без расширения (`backend/tmp`) file-like-эвристика не ловит.
  for (const m of cleaned.matchAll(/(?:[A-Za-z]:)?[\\/]?(?:[\w.-]+[\\/])+[\w.-]+/g)) {
    const value = m[0];
    if (!value.includes("://") && !/^[\d/\\]/.test(value)) out.add(value);
  }
  for (const m of cleaned.matchAll(/[`"']([^`"'\n]{2,})[`"']/g)) {
    const value = m[1].trim();
    if (!value || value.includes("://")) continue;
    if (/[\\/]/.test(value) || /^\.[A-Za-z0-9_-]+$/.test(value)) out.add(value);
  }
  return [...out];
}

/** Начать ход: сбросить scope и взять named-path из сообщения пользователя. */
export function beginDestructiveScope(ctx: ToolContext | undefined, input: string): void {
  const scope = ctx?.destructiveScope;
  // Сабагенты делят ToolContext с родителем: их input не должен перезаписывать
  // named-path родительского хода (иначе параллельный сабагент расширит scope).
  if (!scope || !ctx || (ctx.recursionDepth ?? 0) > 0) return;
  scope.named.clear();
  scope.touched.clear();
  addDestructivePathsFromText(ctx, input);
}

/**
 * Добавить явные пути из текста (ответ `question`, steering). Текст без путей
 * («Убрать другой мусор») scope не расширяет.
 */
export function addDestructivePathsFromText(ctx: ToolContext | undefined, text: string): void {
  const scope = ctx?.destructiveScope;
  if (!scope || !ctx || (ctx.recursionDepth ?? 0) > 0) return;
  for (const path of extractDestructivePaths(text)) {
    scope.named.add(normalizeDestructivePath(ctx.baseDir, path));
  }
}

/** Запомнить пути успешной файловой мутации как «тронутые» в этом ходе. */
export function markDestructiveTouched(
  ctx: ToolContext,
  toolName: string,
  call: ToolCall,
): void {
  const scope = ctx.destructiveScope;
  if (!scope || !TOUCHED_TOOLS.has(toolName)) return;
  for (const value of pathValues(toolName, call)) {
    scope.touched.add(normalizeDestructivePath(ctx.baseDir, value));
  }
}

/** Все строковые path-аргументы вызова ( `path`, `from`, `to`). */
function pathValues(toolName: string, call: ToolCall): string[] {
  if (toolName === "move_file") {
    return [call.arguments.from, call.arguments.to].filter(
      (v): v is string => typeof v === "string" && v.trim() !== "",
    );
  }
  const raw = call.arguments.path;
  return typeof raw === "string" && raw.trim() !== "" ? [raw] : [];
}

/** Гейт destructive-тула: `null` — путь разрешён, иначе блок до хендлера. */
export function checkDestructiveScope(
  ctx: ToolContext,
  tool: RegisteredTool,
  call: ToolCall,
): ToolResult | null {
  const scope = ctx.destructiveScope;
  if (!scope || !DESTRUCTIVE_TOOLS.has(tool.name)) return null;
  for (const value of pathValues(tool.name, call)) {
    const abs = normalizeDestructivePath(ctx.baseDir, value);
    if (isAllowed(ctx, scope, abs, call.id)) continue;
    logSecurityBlock(
      ctx.sessionId,
      tool.name === "delete_file" ? "file_delete" : "file_write",
      "Destructive path outside current turn scope",
      value,
    );
    return {
      success: false,
      blocked: true,
      output: t("tool.destructive_scope_blocked", { path: value }),
      toolCallId: call.id,
    };
  }
  return null;
}

/** Разрешён ли путь: named/touched/allowlist/approve. */
function isAllowed(
  ctx: ToolContext,
  scope: DestructiveScope,
  abs: string,
  callId: string,
): boolean {
  if ([...scope.named].some((root) => isWithin(abs, root))) return true;
  if ([...scope.touched].some((root) => isWithin(abs, root))) return true;
  const allow = ctx.writePathAllowlist ?? [];
  if (allow.some((root) => isWithin(abs, normalizeDestructivePath(ctx.baseDir, resolve(root))))) {
    return true;
  }
  return Boolean(ctx.approvals?.consume(abs, callId));
}
