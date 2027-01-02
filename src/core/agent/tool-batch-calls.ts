/**
 * Жизненный цикл вызова тула: подготовка, исполнение, финализация.
 * Вынесено из `tool-batch.ts`: общий код для serial/parallel путей,
 * оркестрация и recovery-сигналы остаются там.
 */
import { t } from "../../i18n/index";
import { visibleFileContent } from "../../modules/security/data-policy/file-content";
import type { ToolExecutor } from "../../tools/executor";
import type { ToolResult } from "../../tools/types";
import type { SessionLogger } from "../session-logger";
import type { LoopState } from "./loop-state";
import type { OnMeta, ToolCall, ToolEvent } from "../types";
import type { ToolBatchDeps } from "./tool-batch";
import { errMsg } from "../../utils";
import { appendErrorMeta, summarizeToolArgs, truncateToolOutput } from "./tool-output";
import { queueToolImages } from "./tool-images";
import { imageEventFields, renderToolResultMeta } from "./tool-result-meta";
import { recordRepeatedToolFailure } from "./failure-memory";
import { recordWebWaste } from "./web-repeat";
import { recordToolTargetFailure } from "./target-failures";
import { isPolicyBlock, isReadOnlyGuardBlock, isValidationFailure } from "./validation-failure";
import { maybeLogToolcallHint } from "../../modules/recovery/toolcall-hint";
import {
  bumpBudgetAfterWriteTooLarge,
  detectScriptWorkaround,
  emitSynthesizedToolResults,
  persistResultImages,
  proactiveBudgetAfterLargeWrite,
  trackToolResultSideEffects,
} from "./tool-batch-effects";

/** Информационные read-only тулы, чей "фейл" — ожидаемое поведение. */
const INFO_TOOLS = new Set(["file_info"]);

/** Параметры пакета, общие для всех вызовов. */
export interface ToolCallRunnerInit {
  deps: ToolBatchDeps;
  state: LoopState;
  iteration: number;
  toolCalls: ToolCall[];
  boundedToolNames: Set<string>;
  slog?: SessionLogger;
  onTool?: (ev: ToolEvent) => void;
  onMeta?: OnMeta;
  answeredToolCallIds: Set<string>;
  summaries: string[];
  digestMode: "full" | "failures" | "off";
}

/** Итог исполнения одного вызова: результат и снимки для рендера. */
export interface ToolCallExecution {
  result: ToolResult;
  duration: number;
  tokensBeforeTool: number;
  costBeforeTool: number | undefined;
  shutdown: boolean;
}

/**
 * Исполнитель вызовов одного пакета. Держит batch-scoped счётчики
 * (`anyToolFailed`/`batchHasSuccess`), которые читает оркестратор после
 * цикла, и общий набор `answeredToolCallIds` для синтеза заглушек.
 */
export class ToolCallRunner {
  private anyToolFailed = false;
  private batchHasSuccess = false;
  private lastValidationFailure: { call: ToolCall; result: ToolResult } | undefined;

  constructor(private readonly init: ToolCallRunnerInit) {}

  /** RCV-3: последняя ошибка валидации пакета — вход recovery-сабагента. */
  get recoveryCandidate(): { call: ToolCall; result: ToolResult } | undefined {
    return this.lastValidationFailure;
  }

  /** Был ли в пакете хоть один фейл (кроме информационных тулов). */
  get hadFailure(): boolean {
    return this.anyToolFailed;
  }

  /** Был ли в пакете хоть один успех. */
  get hadSuccess(): boolean {
    return this.batchHasSuccess;
  }

  /** Досылает `role:"tool"`-заглушки для вызовов без результата. */
  synthesizePending(): void {
    emitSynthesizedToolResults(
      this.init.deps.contextManager,
      this.init.toolCalls,
      this.init.answeredToolCallIds,
      this.init.deps.logger,
    );
  }

  /** До выполнения: сброс scope, hook-и вызова, UI-старт, запись вызова. */
  prepare(call: ToolCall): void {
    const { pluginManager, toolExecutor, contextManager, logger } = this.init.deps;
    const { iteration, slog, onTool } = this.init;
    this.init.deps.setScope();
    pluginManager.runOnToolCall({
      toolName: call.name,
      args: call.arguments, baseDir: this.init.deps.baseDir,
    });
    pluginManager.runOnToolStart(
      { iteration, logger, contextManager, sessionManager: this.init.deps.sessionManager, baseDir: this.init.deps.baseDir },
      { id: call.id, name: call.name, arguments: call.arguments },
    );
    const toolIcon = toolExecutor.getRegistry().get(call.name)?.icon;
    onTool?.({ type: "start", tool: call.name, args: call.arguments, callId: call.id, icon: toolIcon });
    slog?.logToolCall(call, iteration);
  }

  /** Исполнение через executor; `shutdown` — итерация прервана. */
  async execute(call: ToolCall, executor: ToolExecutor): Promise<ToolCallExecution> {
    const { contextManager, logger, costTracker, getAbortSignal, isShutdownRequested } = this.init.deps;
    const { slog } = this.init;
    const startTime = Date.now();
    const tokensBeforeTool = contextManager.getEstimatedTokens();
    // Стоимость именно этого вызова (subagent/mcp тратят токены).
    const costBeforeTool = costTracker.total;
    let result: ToolResult;
    // Отключённый тул: детерминированный non-retryable ответ вместо обходов.
    if (this.init.state.disabledTools.has(call.name)) {
      // AQC-4: модель видит описание сбоя, а не текст проваленного вызова.
      const failures = this.init.state.toolFailureCounts.get(call.name);
      const detail = failures?.samples?.[0] || failures?.error || "no diagnostic captured";
      return {
        result: {
          success: false,
          output: t("exec.tool_flailing_blocked", {
            tool: call.name,
            count: String(failures?.count ?? 0),
            detail: detail.slice(0, 160),
          }),
          errorMeta: { code: "TOOL_DISABLED", retryable: false },
        },
        duration: 0,
        tokensBeforeTool,
        costBeforeTool,
        shutdown: isShutdownRequested(),
      };
    }
    try {
      result = await executor.execute(call, getAbortSignal());
    } catch (err) {
      // Abort во время тула должен распространяться, чтобы сессия завершилась
      // чисто. Любой ДРУГОЙ throw (баг тула/плагина, сбежавший из executor)
      // не должен убивать сессию — деградируем до failed-результата.
      if (err instanceof Error && err.name === "AbortError") {
        this.synthesizePending();
        throw err;
      }
      logger.diagnostic("warn", `Tool ${call.name} threw: ${errMsg(err)}`);
      // INV-15: «попытка тула сорвалась» — отдельный сигнал, чтобы исключение
      // хендлера, проглоченное в failed-результат, было отличимо от обычного
      // `tool_result success:false` (у того причина — контент, не баг).
      slog?.logDiagnosticEvent("tool_attempt", {
        source: `tool:${call.name}`,
        operation: "tool.execute",
        kind: "failed",
        cause: errMsg(err),
      });
      result = {
        success: false,
        output: `${t("error.prefix")}${errMsg(err)}`,
        toolCallId: call.id,
      };
    }
    return {
      result,
      duration: Date.now() - startTime,
      tokensBeforeTool,
      costBeforeTool,
      shutdown: isShutdownRequested(),
    };
  }

  /** После выполнения: плагины/UI/контекст/учёт. Всегда serial, в порядке вызовов. */
  async finalize(call: ToolCall, exec: ToolCallExecution): Promise<void> {
    const { deps } = this.init;
    const { config, pluginManager, contextManager, logger } = deps;
    const { iteration, slog, onTool, onMeta, boundedToolNames, summaries, digestMode } = this.init;
    const { result, duration, tokensBeforeTool, costBeforeTool } = exec;

    // Plugin-level блок считается неудачей для honest-stop: перебор
    // заблокированных вариантов — та же петля, а «нейтральность» замораживала
    // счётчик навсегда (§1.7 аудита). Успехом блок при этом не становится.
    // AQC-4: plugin-level блоки намеренно считаются фейлами для honest-stop —
    // этот контракт не меняем. RCV-1 влияет только на отключение тула и на
    // recovery, а не на счётчики пакетов.
    const readOnlyGuardBlock = isReadOnlyGuardBlock(call.name, result);
    const policyBlock = isPolicyBlock(result);
    if (!result.success && !readOnlyGuardBlock && !policyBlock && !INFO_TOOLS.has(call.name)) this.anyToolFailed = true;
    if (result.success) this.batchHasSuccess = true;
    if (!result.success && !readOnlyGuardBlock && !policyBlock && isValidationFailure(result)) this.lastValidationFailure = { call, result };

    trackToolResultSideEffects(deps, this.init.state, call, result);
    bumpBudgetAfterWriteTooLarge(this.init.state, call, result);
    proactiveBudgetAfterLargeWrite(this.init.state, call, result);
    pluginManager.runOnToolEnd(
      { iteration, logger, contextManager, sessionManager: deps.sessionManager, baseDir: deps.baseDir },
      { id: call.id, name: call.name, arguments: call.arguments },
      result,
      duration,
    );
    renderToolResultMeta(deps, iteration, result, onMeta);

    const truncatedOutput = truncateToolOutput(
      result.output,
      contextManager.getBudget(),
      contextManager.getEstimatedTokens(),
      boundedToolNames.has(call.name),
    );
    contextManager.addMessage({
      role: "tool",
      content: appendErrorMeta(truncatedOutput, result.errorMeta),
      name: call.name,
      tool_call_id: call.id,
      success: result.success,
      blocked: result.blocked,
      arguments: call.arguments,
    });
    this.init.answeredToolCallIds.add(call.id);

    // Изображения тула (browser screenshot и т.п.) встают в очередь и
    // прицепятся к следующему user-сообщению — обычно к <system-summary>
    // в конце этого же batch'а. В role:"tool" строку base64 не пишем.
    queueToolImages(contextManager, result.images);

    // Персист полноразмерных ассетов для web-ленты/истории: refs уходят в
    // событие (live) и в session.jsonl (replay). Шифрованная сессия → refs
    // пусты, forwarder позаботится о inline-фолбэке.
    persistResultImages(slog, result, config);

    const tokensAfterTool = contextManager.getEstimatedTokens();
    const costAfterTool = deps.costTracker.total;
    onTool?.({
      type: "end",
      tool: call.name,
      args: call.arguments,
      callId: call.id,
      duration,
      error: !result.success,
      output: typeof result.output === "string" ? result.output : undefined,
      ...imageEventFields(result),
      ctxDelta: tokensAfterTool - tokensBeforeTool, context: result.context,
      costUsd:
        costBeforeTool !== undefined && costAfterTool !== undefined
          ? costAfterTool - costBeforeTool
          : undefined,
    });

    // Дублировать вывод в <system-summary>? Сам результат уже ушёл
    // `role:"tool"`; копия стоит ~13% prompt-токенов (spec
    // 2026-10-26-tool-digest-channel-design).
    if (digestMode === "full" || (digestMode === "failures" && !result.success)) {
      summaries.push(
        `[Tool: ${call.name}${summarizeToolArgs(call.arguments)} → ${visibleFileContent(truncatedOutput, 200)}]`,
      );
    }

    // Скрипт-обход: после блока безопасности запись shell-скрипта-обёртки —
    // nudge один раз, обобщённо (без привязки к тулу/языку).
    if (detectScriptWorkaround(this.init.state, call, result)) {
      summaries.push(t("exec.script_workaround_nudge"));
    }

    // Три провала одной цели → директива перечитать файл (structural-сигнал).
    const targetDirective = recordToolTargetFailure(this.init.state, call, result);
    if (targetDirective) summaries.push(targetDirective);

    if (config.session.autoSave) {
      slog?.logToolResult(call, result, duration, iteration, result.imageRefs);
    }
    await deps.compactionService.compactAfterTool(this.init.state);
    recordRepeatedToolFailure(this.init.state, call, result, {
      memoryStore: deps.memoryStore,
      contextManager: deps.contextManager,
      logger,
    });
    recordWebWaste(this.init.state, call.name, call.arguments);

    // LM-4: отказы разбора на локальной модели — совет про parser/template.
    const failures = this.init.state.toolFailureCounts.get(call.name)?.count ?? 0;
    const logged = maybeLogToolcallHint(
      {
        model: config.model,
        providerType: config.provider?.type ?? "",
        failures,
        error: String(result.output ?? ""),
        alreadyLogged: this.init.state.toolcallHintLogged,
      },
      (cause) => slog?.logDiagnosticEvent("tool_degraded", {
        source: "module:recovery", operation: "toolcall.parser", kind: "degraded", cause,
      }),
    );
    if (logged) this.init.state.toolcallHintLogged = true;
  }
}
