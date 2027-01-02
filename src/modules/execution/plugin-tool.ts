// Туловые хуки execution-плагина (вынесено из `execution-plugin.ts`,
// правило 6): план-варнинги, журнал вызовов для stuck-детектора, пофайловый
// typecheck, bash-фейлы, автопродвижение и автопоиск ошибки. Логика перенесена
// дословно.
import type { ToolCall, ToolContext, ToolResult } from "../../tools/types";
import { t } from "../../i18n/index";
import { detectTestResults } from "../../tools/bash";
import { SHELL_UNAVAILABLE_ERROR_CODE } from "../../tools/bash-spawn-error";
import { forbiddenWindowsCommand } from "./windows-commands";
import { platform } from "os";
import {
  FS_MUTATING_TOOLS,
  MAX_PLAN_WARNINGS_BEFORE_BLOCK,
  type ExecutionPluginDeps,
  type ExecutionToolContext,
} from "./plugin-state";
import { autoMarkDeletedStep, recordPlanMutation, recordTypecheckOutcome } from "./plugin-plan";
import { bashMutatesFiles } from "./bash-mutation";
import { READ_ONLY_STREAK_THRESHOLD, READ_ONLY_TOOLS } from "./stuck-tracker";
import { hasEmbeddedExitFailure, isBashNonProgress } from "./tool-progress";
import { isPolicyBlock } from "../../core/api";

/**
 * Меняет ли вызов файлы на диске — сигнал финального аудита (нужен ли тест-прогон).
 * `bash` судится по команде: успешный `netstat`/`nvidia-smi` — не мутация
 * (иначе ops-задача гоняет тесты чужого проекта, ses_mx75dslb).
 */
export function toolMutatesFiles(name: string, args?: Record<string, unknown>): boolean {
  if (name === "bash") return bashMutatesFiles(String(args?.command ?? ""));
  return FS_MUTATING_TOOLS.has(name);
}

export function runBeforeTool(deps: ExecutionPluginDeps, call: ToolCall): true | string {
  // Мягкий nudge read-only стрика модель игнорирует (36 чтений подряд в
  // ses_mxn3zjf7). После порога чтение блокируется: план/правка/вопрос
  // сбрасывают стрик, а read-only задача сюда не попадает (flag).
  if (
    READ_ONLY_TOOLS.has(call.name) &&
    deps.stuckDetector.hasReadOnlyStreak() &&
    deps.stuckDetector.getReadOnlyStreak() > READ_ONLY_STREAK_THRESHOLD
  ) {
    return t("exec.read_only_blocked", {
      count: String(deps.stuckDetector.getReadOnlyStreak()),
    });
  }
  const warning = deps.checkPlanAlignment(call);
  if (warning) {
    deps.pendingMessages.push({
      role: "user",
      content: `<system-summary>${warning}</system-summary>`,
    });
    deps.state.consecutivePlanWarnings++;
    if (deps.state.consecutivePlanWarnings >= MAX_PLAN_WARNINGS_BEFORE_BLOCK) {
      deps.pendingMessages.push({
        role: "user",
        content: `<system-summary>${t("exec.plan_blocked", { step: String(deps.trackerRef.current?.getCurrentStep()?.id ?? "?"), max: MAX_PLAN_WARNINGS_BEFORE_BLOCK })}</system-summary>`,
      });
      // Блок с явной причиной, чтобы модель видела, ПОЧЕМУ вызов
      // заблокирован (executor показывает через tool.blocked_reason).
      return t("exec.plan_blocked", {
        step: String(deps.trackerRef.current?.getCurrentStep()?.id ?? "?"),
        max: MAX_PLAN_WARNINGS_BEFORE_BLOCK,
      });
    }
  }
  // Счётчик дрейфа сбрасывается на смене шага (onBeforeThink/resetStepFlags),
  // а не случайным on-path вызовом: иначе scope creep никогда не упрётся в лимит.
  return true;
}

export function runToolCall(deps: ExecutionPluginDeps, ctx: ExecutionToolContext): void {
  const toolName = typeof ctx?.toolName === "string" ? ctx.toolName : undefined;
  const args = ctx?.args as Record<string, unknown> | undefined;
  if (toolName && args) {
    deps.stuckDetector.recordToolCall(toolName, args);
    recordPlanMutation(deps, toolName, args);
  }
}

export function runAfterTool(deps: ExecutionPluginDeps, ctx: ToolContext & { onMeta?: (text: string) => void }, call: ToolCall, result: ToolResult): void {
  // Policy-блок guard'а (широкий скан) — редирект, а не ошибка тула:
  // не копит consecutiveFailures/bash-flailing и не уходит в память ошибок.
  if (isPolicyBlock(result)) return;
  // Файловая мутация хода → финальному аудиту есть что ломать тестами.
  // bash судим по команде, а не по успеху: read-only диагностика (netstat,
  // nvidia-smi, curl) не должна запускать тестовый прогон проекта.
  if (result.success && toolMutatesFiles(call.name, call.arguments)) {
    deps.state.mutatedThisTurn = true;
  }
  // Запоминаем каждый вызов bash (успех или нет): детекция рассуждает,
  // напр., о повторных прогонах с пустым выводом.
  if (call.name === "bash") {
    deps.stuckDetector.recordBashOutput(
      String(call.arguments?.command ?? ""),
      String(result.output ?? ""),
    );
  }
  autoMarkDeletedStep(deps, call, result);
  // write/edit/bash с успехом, но type/syntax-ошибкой в выводе — НЕ успех:
  // модель чинит реальную ошибку, а не переписывает файл вслепую. Кормим
  // stuck-детектор, чтобы сработал хинт rewrite-петли.
  const toolText = String(result.output ?? "");
  const hasTypeError = /error TS\d+|\[Project typecheck failed\]|\[Syntax check failed\]/.test(
    toolText,
  );
  // Bash-успех с пустым выводом или вложенным `code: N` — не прогресс:
  // иначе ложный success сбрасывает stuck-счётчики и петля живёт вечно.
  const bashNonProgress = call.name === "bash" && isBashNonProgress(toolText);
  const bashEmbeddedFailure = call.name === "bash" && hasEmbeddedExitFailure(toolText);
  if (hasTypeError) {
    deps.stuckDetector.recordToolError(call.name, toolText.slice(0, 300));
  }
  recordTypecheckOutcome(deps, call, result, toolText);
  if (!result.success) {
    // Исход bash-попытки кормим во флейлинг-окно ДО пер-командной обработки —
    // ротация разных фейлящихся команд (wc → cat → Get-Content → …) обязана
    // триггерить детектор.
    if (call.name === "bash") {
      // Причину берём из классификатора S1 (errorMeta), не парсим вывод.
      deps.stuckDetector.recordBashAttempt(
        false,
        result.errorMeta?.code === SHELL_UNAVAILABLE_ERROR_CODE,
      );
    }
    // Hard stop для запрещённых Windows-команд: после второго фейла той же
    // запрещённой команды (grep/sed/ls/find/…) инжектим STOP, чтобы сессия
    // не жгла bash-вызовы на командах без cmd.exe. Зеркалит собственный
    // win32-gated hard-stop тула bash (src/tools/bash.ts) — на macOS/Linux
    // эти команды есть и фейлятся по легитимным причинам.
    if (call.name === "bash" && platform() === "win32") {
      const cmd = String(call.arguments?.command ?? "");
      const forbidden = forbiddenWindowsCommand(cmd);
      if (forbidden) {
        const n = (deps.forbiddenBashFailures.get(forbidden) || 0) + 1;
        deps.forbiddenBashFailures.set(forbidden, n);
        if (n === 2) {
          deps.pendingMessages.push({
            role: "user",
            content: `<system-summary>${t("exec.forbidden_cmd", { cmd: forbidden })}</system-summary>`,
          });
        }
      }
    }
    // Type/syntax-ошибка в иначе "успешном" результате уже записана выше.
    // Фейлящийся вызов (result.success === false) иначе посчитал бы ту же
    // ошибку дважды (typecheck-ветка + failure-ветка), раздув счётчик
    // error-сигнатур и триггернув веб-поиск на половине порога.
    if (!hasTypeError) {
      deps.stuckDetector.recordToolError(call.name, result.output);
    }
  } else if (bashNonProgress) {
    // Ложный success обёртки или пустой вывод не считается прогрессом:
    // recordToolSuccess() сбросил бы toolErrors/iterationsOnCurrentStep и
    // петля повторов никогда не дошла бы до эскалации (GYM-RAT).
    if (bashEmbeddedFailure) {
      deps.stuckDetector.recordToolError(call.name, toolText);
      deps.stuckDetector.recordBashAttempt(false);
    } else {
      deps.stuckDetector.recordBashAttempt(true);
    }
  } else {
    // "Успешная" запись/правка может нести type/syntax-ошибку (lint-on-write
    // хук аппендит её, оставляя success:true). Скормленный здесь
    // recordToolSuccess() отменял recordToolError выше на том же вызове —
    // rewrite-loop сигнал не накапливался.
    if (!hasTypeError) deps.stuckDetector.recordToolSuccess(call.name);
    if (call.name === "bash") {
      deps.stuckDetector.recordBashAttempt(true);
    }

    // Успешно отработавшая команда bash с кодом — предлагаем маркить шаг
    // done, если только вывод не показывает упавшие тесты (их нельзя
    // репортить чистым успехом).
    if (call.name === "bash" && result.success) {
      const cmd = String(call.arguments?.command ?? "");
      const testRun = detectTestResults(String(result.output ?? ""));
      if (testRun && testRun.failed > 0) {
        deps.pendingMessages.push({
          role: "user",
          content: `<system-summary>${t("exec.test_fail_summary", {
            framework: testRun.framework,
            failed: String(testRun.failed),
            passed: String(testRun.passed),
          })}</system-summary>`,
        });
      } else if (testRun && testRun.failed === 0 && testRun.passed > 0) {
        deps.pendingMessages.push({
          role: "user",
          content: `<system-summary>${t("exec.test_pass_summary", {
            framework: testRun.framework,
            passed: String(testRun.passed),
            cmd,
          })}</system-summary>`,
        });
      }
    }
  }

  if (result.success && (call.name === "write_file" || call.name === "edit_file")) {
    const filePath = call.arguments?.path as string;
    if (filePath) {
      deps.stuckDetector.recordFileRewrite(filePath);
      if (deps.stuckDetector.hasExcessiveRewrites()) {
        const file = deps.stuckDetector.getExcessiveRewriteFile();
        const count = deps.stuckDetector.getFileRewriteCount(file!);
        if (ctx.onMeta) {
          ctx.onMeta(
            t("exec.file_rewrite_warning", {
              file: file!,
              count: String(count),
            }),
          );
        }
      }
    }
  }

  // Автопродвижение срабатывает после каждого успешного ФС-МУТИРУЮЩЕГО
  // тула, не только write_file/edit_file. Мелкие модели часто создают файлы
  // через bash (`echo ... > f`, heredoc'и) или delete/move через shell
  // вместо выделенных тулов — план тогда не двигается с шага, хотя
  // deliverables на диске (сертификация 3.5/3.8: файлы на месте, план
  // висит на 1/4 и 4/5). Read-only тулы исключены: успешный read/glob иначе
  // закрыл бы шаг "Update X", чей файл существует с раннего шага, — без
  // единой правки. advancePlanIfStepComplete — no-op, если токены не резолвятся.
  if (result.success && FS_MUTATING_TOOLS.has(call.name)) {
    deps.advancePlanIfStepComplete(ctx.sessionLog);
  }

  // Автопоиск в вебе повторяющейся ошибки (fire-and-forget, результаты
  // падают в pendingMessages на следующем флаше onBeforeThink).
  deps.maybeSearchError(ctx, call);
}
