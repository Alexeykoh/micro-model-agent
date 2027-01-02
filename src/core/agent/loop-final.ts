/**
 * Вынужденный финал после исчерпания ходов (`TurnCoordinator`, INV-C7):
 * tool-less ответ → critic → audit → запись. Вынесено из `loop-run.ts`
 * (правило ≤300 строк), поведение прежнее.
 */
import type { AgentDeps } from "../agent";
import type { OnMeta, StopReason } from "../types";
import type { SessionLogger } from "../session-logger";
import type { LoopState } from "./loop-state";
import type { TokenTracker } from "./token-tracker";
import type { CriticGate } from "./critic-gate";
import type { AuditGate } from "./audit-gate";
import type { DraftSink } from "./draft-buffer";
import { gatherTurnToolEvents } from "./critic-events";
import { buildMemoryExcerpt } from "../../modules/memory/excerpt";
import { recordFinalAnswer } from "./turn-output";
import { t } from "../../i18n/index";

/**
 * Сколько раз деградированная проверка критика даёт один повтор с запросом
 * verification, прежде чем честно перейти в fail-open.
 */
const CRITIC_DEGRADED_RETRY_LIMIT = 1;

export interface ForcedFinalInput {
  deps: AgentDeps;
  state: LoopState;
  tokenTracker: TokenTracker;
  slog: SessionLogger;
  criticGate: CriticGate;
  auditGate: AuditGate;
  draft: DraftSink;
  gateMeta?: OnMeta;
  input: string;
  reason: StopReason;
  finalize(onChunk?: (chunk: string) => void): Promise<string>;
  isShutdownRequested(): boolean;
}

/**
 * Запускает финальный проход; `true` — пользователь прервал ход сразу после
 * генерации (caller завершает турн без повторного результата).
 */
export async function runForcedFinal(inp: ForcedFinalInput): Promise<boolean> {
  const { deps, state, slog, criticGate, auditGate, draft, gateMeta, input, reason } = inp;
  const { config, logger, contextManager } = deps;
  logger.diagnostic("info", `Forcing final answer without tools (${reason})`);
  let finalText = await inp.finalize(draft.onText);
  if (inp.isShutdownRequested()) {
    draft.discard();
    state.stopReason = reason;
    return true;
  }

  const criticStarted = Date.now();
  const action = await criticGate.evaluate({
    state,
    iteration: state.iteration,
    logger,
    contextManager,
    slog,
    task: input,
    baseDir: deps.baseDir,
    sessionId: deps.sessionManager?.getActiveMeta()?.id,
    planSummary: deps.planSummary?.() ?? undefined,
    planPendingSteps: deps.planPendingSteps?.() ?? undefined,
    toolEvents: gatherTurnToolEvents(
      contextManager,
      state.criticHistoryMark,
      deps.sessionManager?.getActiveMeta()?.id,
    ),
    beforeFinish: true,
    forcedFinal: true,
    answerText: finalText,
    // Срез памяти хода: критик сверяет restate с заметками, а не с вебом.
    memoryExcerpt: buildMemoryExcerpt(deps.memoryStore),
    onMeta: gateMeta,
  });
  const criticMs = Date.now() - criticStarted;
  slog.logGateTiming({
    iteration: state.iteration,
    total: criticMs,
    gates: { critic: criticMs },
  });
  if (action === "degraded" && state.criticDegradedCycles < CRITIC_DEGRADED_RETRY_LIMIT) {
    // AQC-3: деградированная проверка на шаге с check → один повтор с запросом
    // verificaton, дальше честный fail-open (как и в обычном гейте).
    state.criticDegradedCycles++;
    contextManager.addMessage({
      role: "user",
      content: `<system-summary>${t("critic.degraded_retry")}</system-summary>`,
    });
    // Аудит был запущен спекулятивно на старом тексте — результат не берём.
    auditGate.discard();
    draft.discard();
    finalText = await inp.finalize(draft.onText);
  } else if (action === "retry") {
    auditGate.discard();
    draft.discard();
    finalText = await inp.finalize(draft.onText);
  }

  const auditVerdict = await auditGate.evaluate({
    state,
    iteration: state.iteration,
    maxIterations: config.maxToolIterations,
    logger,
    contextManager,
    slog,
    onMeta: gateMeta,
  });
  if (auditVerdict?.action === "reject") {
    draft.discard();
    finalText = await inp.finalize(draft.onText);
    state.auditFailed = true;
  }
  draft.flush();
  recordFinalAnswer(deps, state, finalText, slog);
  state.stopReason = reason;
  return false;
}
