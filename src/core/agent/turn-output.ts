/**
 * Фаза вывода/финализации хода агента (`TurnCoordinator`, INV-23): эмиссия
 * фаз для плагинов и tool-less форс-финал (один вызов модели без инструментов,
 * когда проверить нечем). Вынесено из `core/agent.ts`.
 */
import type { AgentDeps } from "../agent";
import type { AgentPhase, OnPhase, ReasoningPhaseInfo } from "../types";
import type { LoopState } from "./loop-state";
import type { TokenTracker } from "./token-tracker";
import type { SessionLogger } from "../session-logger";
import { hasToolCallMarkup, isPromiseOnly, stripToolCallMarkup } from "./final-answer-text";
import { repairToolCallPairing } from "./tool-pairing";
import { contextLogGuard } from "./context-egress";
import { t } from "../../i18n/index";
import { errMsg } from "../../utils";

/** Мутабельный вид `Agent`, которым владеет фаза вывода. */
export interface TurnOutputHost {
  deps: AgentDeps;
  /** Сигнал текущего хода (Esc). */
  abortSignal?: AbortSignal;
  /** Пользователь инициировал shutdown — стрим завершаем досрочно. */
  isShutdownRequested(): boolean;
}

/** Рассылает фазу агента плагинам и наружному колбэку. */
export function emitPhase(
  host: TurnOutputHost,
  iteration: number,
  phase: AgentPhase,
  onPhase?: OnPhase,
  info?: ReasoningPhaseInfo,
): void {
  host.deps.pluginManager.runOnPhase?.(
    {
      iteration,
      logger: host.deps.logger,
      contextManager: host.deps.contextManager,
      baseDir: host.deps.baseDir,
    },
    phase,
  );
  onPhase?.(phase, info);
}

/**
 * Пустой форс-финал (INV-15): ход не получил ответа. Структурный шов, чтобы
 * сигнал проверялся без полного `AgentDeps`.
 */
export function reportEmptyFinalize(
  slog: Pick<SessionLogger, "logError"> | undefined,
  reason: string | null | undefined,
): void {
  slog?.logError({
    source: "core",
    operation: "turn.finalize_without_tools",
    kind: "failed",
    cause: `empty answer after forced finalize (${reason ?? "unknown"})`,
    recoverable: true,
  });
}

/**
 * Аварийное завершение без тулов: один вызов модели с пустым набором
 * инструментов. Ответ принимается как финальный; гейты пропускаются — мы
 * остановились именно потому, что проверить нечем. Возвращает текст ответа.
 */
export async function finalizeWithoutTools(
  host: TurnOutputHost,
  state: LoopState,
  tokenTracker: TokenTracker,
  onChunk?: (chunk: string) => void,
  slog?: SessionLogger,
  /** false — не писать assistant-сообщение до прохождения critic/audit. */
  record = true,
): Promise<string> {
  const { contextManager } = host.deps;
  contextManager.addMessage({
    role: "user",
    content: `<system-summary>${
      state.finalizeReason === "soft_tool_budget"
        ? t("exec.finalize_soft_budget")
        : t("exec.finalize_no_tools")
    }</system-summary>`,
  });
  // Форс-вызов тоже тратит токены и время — учитываем в метриках и стоимости.
  const runStream = async (sink?: (chunk: string) => void) => {
    const llmStart = Date.now();
    const baseline = tokenTracker.beginIteration(state, contextManager.getEstimatedTokens());
    const final = await streamFinalAnswer(host, state, tokenTracker, baseline, sink);
    const durationMs = Date.now() - llmStart;
    state.totalLlmDuration += durationMs;
    tokenTracker.addCompletionChars(state, final.text.length);
    if (slog) {
      tokenTracker.logUsage(
        state,
        baseline,
        final.text,
        contextManager.getEstimatedTokens(),
        state.iteration,
        durationMs,
        final.decodeMs,
        slog,
      );
    }
    return final.text;
  };
  // Стрим обоих проходов буферизуем: если модель напечатает разметку вызова
  // вместо статуса, черновик нельзя откатить, поэтому отдаём UI только
  // проверенный текст.
  let raw = await runStream();
  // Повтор нужен, когда кроме разметки не осталось ничего: это попытка вызвать
  // тул, а не статус. Если текст статуса уже есть — просто снимаем разметку.
  if (hasToolCallMarkup(raw) && !stripToolCallMarkup(raw)) {
    host.deps.logger.diagnostic(
      "warn",
      "Forced final contained tool-call markup — asking for a plain-text status once",
    );
    contextManager.addMessage({
      role: "user",
      content: `<system-summary>${t("exec.final_no_tool_markup")}</system-summary>`,
    });
    raw = await runStream();
  }
  let text = stripToolCallMarkup(raw);
  const deterministicStatus = (): string => {
    const pending = host.deps.planPendingSteps?.() ?? [];
    return t("exec.final_status_fallback", {
      pending: pending.length
        ? pending.slice(0, 3).join("; ")
        : t("exec.final_status_no_pending"),
    });
  };
  // Обещание действия вместо отчёта: инструментов больше нет, поэтому такой
  // финал бесполезен. Один повтор; если модель снова обещает — детерминированный
  // статус, чтобы ход не заканчивался планом, который никто не выполнит.
  if (isPromiseOnly(text)) {
    host.deps.logger.diagnostic(
      "warn",
      "Forced final looked like a promise — asking for a status once",
    );
    contextManager.addMessage({
      role: "user",
      content: `<system-summary>${t("exec.final_status_required")}</system-summary>`,
    });
    raw = await runStream();
    text = stripToolCallMarkup(raw);
    if (isPromiseOnly(text)) {
      host.deps.logger.diagnostic(
        "warn",
        "Forced final is still a promise — using a deterministic status",
      );
      text = deterministicStatus();
    }
  }
  if (!text.trim()) {
    host.deps.logger.diagnostic(
      "warn",
      "Forced final was empty — using a deterministic status",
    );
    text = deterministicStatus();
  }
  if (text) onChunk?.(text);
  state.lastText = text;
  // Tool-less final has no tool calls: never inherit the previous iteration's
  // `tool_calls` finish reason in the session log.
  state.lastFinishReason = "stop";
  // In-memory context keeps the candidate for a repair retry; the accepted
  // one is logged/saved by `recordFinalAnswer` only.
  contextManager.addMessage({ role: "assistant", content: text });
  if (record) recordFinalAnswer(host.deps, state, text, slog);
  return text;
}

/**
 * Фиксирует принятый финальный ответ: контекст, история сессии, автосохранение.
 * Вынесено из `finalizeWithoutTools`, чтобы `after-review` мог записать ответ
 * только после прохождения critic/audit.
 */
export function recordFinalAnswer(
  deps: AgentDeps,
  state: LoopState,
  text: string,
  slog?: SessionLogger,
): void {
  if (!text.trim()) return;
  state.lastText = text;
  state.finalAnswerAccepted = true;
  if (deps.config.session.autoSave) slog?.saveAssistantMessage(text);
  slog?.logAssistant(text, "", undefined, state.iteration, state.lastFinishReason);
}

/** Стрим tool-less ответа для форс-финала; учитывает API-usage по done-чанкам. */
export async function streamFinalAnswer(
  host: TurnOutputHost,
  state: LoopState,
  tokenTracker: TokenTracker,
  baseline: { promptBefore: number; completionBefore: number },
  onChunk?: (chunk: string) => void,
): Promise<{ text: string; decodeMs: number }> {
  const { contextManager, logger, llmProvider, pluginManager } = host.deps;
  // Taint (T3): форс-финал идёт по тому же правилу, что и обычная итерация.
  const trusted =
    contextLogGuard(
      host.deps.config,
      () => host.deps.sessionManager?.getActiveMeta()?.id,
    )?.target
      .trusted ?? false;
  if (typeof contextManager.setEgressTrusted === "function") {
    contextManager.setEgressTrusted(trusted);
  }
  const egressHistory =
    typeof contextManager.getHistoryForEgress === "function"
      ? contextManager.getHistoryForEgress(trusted)
      : contextManager.getActiveHistory();
  const history = repairToolCallPairing(egressHistory);
  let text = "";
  let firstTokenAt = 0;
  try {
    for await (const chunk of llmProvider.chat(history, [], host.abortSignal, {
      sessionId: host.deps.sessionManager?.getActiveMeta()?.id,
    })) {
      if (host.isShutdownRequested()) break;
      if (chunk.type === "text" && chunk.content) {
        if (!firstTokenAt) firstTokenAt = Date.now();
        text += chunk.content;
        const out = pluginManager.runOnText(
          { iteration: state.iteration, logger, contextManager, baseDir: host.deps.baseDir },
          chunk.content,
        );
        onChunk?.(out);
      }
      if (chunk.type === "done" && chunk.finishReason) {
        state.lastFinishReason = chunk.finishReason;
      }
      if (chunk.type === "done" && chunk.usage) {
        tokenTracker.recordApiUsage(state, baseline, chunk.usage);
      }
    }
  } catch (e) {
    logger.diagnostic("warn", `finalizeWithoutTools failed: ${errMsg(e)}`);
  }
  return { text, decodeMs: firstTokenAt ? Math.max(1, Date.now() - firstTokenAt) : 0 };
}
