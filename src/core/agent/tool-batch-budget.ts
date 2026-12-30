/** BCP-3 / KE5QXH: мягкий бюджет вызовов тулов на ход. */
import { t } from "../../i18n/index";
import type { Logger } from "../../logger/app-logger";
import type { LoopState } from "./loop-state";
import { issueDirective, type DirectiveSink } from "./directives";
import {
  SOFT_BUDGET_BOOKKEEPING_GRACE,
  SOFT_BUDGET_CEILING_ABSOLUTE_MAX,
  SOFT_BUDGET_CEILING_RATIO,
  SOFT_BUDGET_EXTENSION,
  SOFT_TOOL_BUDGET,
  SOFT_TOOL_BUDGET_MAX_CONFIG,
  SOFT_TOOL_BUDGET_RATIO,
} from "./constants";

/**
 * Эффективный мягкий бюджет для текущей конфигурации хода.
 *
 * Нижняя граница — исторические 16 вызовов (защита от тривиальных задач,
 * ушедших в 18 тулов). Верхняя — доля от жёсткого `maxToolIterations`: при
 * лимите 200 модель получает 150 вызовов вместо 16 и может довести задачу до
 * конца за один ход. Никогда не превышает сам hard cap.
 */
export function effectiveSoftToolBudget(maxToolIterations: number): number {
  if (!Number.isFinite(maxToolIterations) || maxToolIterations <= 0) return SOFT_TOOL_BUDGET;
  const capped = Math.min(maxToolIterations, SOFT_TOOL_BUDGET_MAX_CONFIG);
  const scaled = Math.floor(capped * SOFT_TOOL_BUDGET_RATIO);
  return Math.max(SOFT_TOOL_BUDGET, Math.min(scaled, capped));
}

/** KE5QXH: абсолютный потолок вызовов, который прогресс уже не расширяет. */
export function softToolBudgetCeiling(maxToolIterations: number): number {
  const budget = effectiveSoftToolBudget(maxToolIterations);
  if (!Number.isFinite(maxToolIterations) || maxToolIterations <= 0) return budget;
  const capped = Math.min(maxToolIterations, SOFT_TOOL_BUDGET_MAX_CONFIG);
  const scaled = Math.floor(capped * SOFT_BUDGET_CEILING_RATIO);
  return Math.max(budget, Math.min(scaled, SOFT_BUDGET_CEILING_ABSOLUTE_MAX));
}

/**
 * После исчерпания мягкого бюджета при незакрытом плане дать одну короткую
 * фору (+8 вызовов), чтобы модель могла вызвать plan_step/re-plan, а не
 * упереться в tool-less финал и аудит с требованием закрыть шаг.
 */
export function extendBudgetForPendingPlan(state: LoopState, pendingSteps: number): boolean {
  if (
    state.finalizeReason !== "soft_tool_budget" ||
    state.postBudgetPlanGraceUsed ||
    pendingSteps <= 0
  ) {
    return false;
  }
  state.postBudgetPlanGraceUsed = true;
  state.finalizeReason = null;
  state.softToolBudget = Math.min(
    state.softToolBudgetCeiling,
    state.toolCallsThisTurn + SOFT_BUDGET_BOOKKEEPING_GRACE,
  );
  return true;
}

export function softBudgetDue(state: LoopState): boolean {
  return state.toolCallsThisTurn >= state.softToolBudget;
}

/**
 * KE5QXH: бюджет достигнут. Раньше это всегда был tool-less финал, из-за
 * чего длинная но прогрессивная задача рвалась на отдельные ходы-продолжения.
 * Теперь прогрессивный батч (новые ключи + успех) покупает следующие вызовы
 * до потолка и один раз получает директиву сойтись к финалу. Батч без
 * прогресса (дубли/неудачи) финализирует сразу — защита от looping жива.
 */
export function softBudgetGate(
  state: LoopState,
  progressed: boolean,
  planIncomplete: boolean,
  sink: DirectiveSink,
  logger: Logger,
  bookkeepingOnly = false,
): boolean {
  if (!softBudgetDue(state)) return false;
  if (progressed && state.softToolBudget < state.softToolBudgetCeiling) {
    const next = Math.min(
      state.softToolBudgetCeiling,
      Math.max(state.toolCallsThisTurn, state.softToolBudget) + SOFT_BUDGET_EXTENSION,
    );
    const grew = next > state.softToolBudget;
    state.softToolBudget = next;
    if (!state.softBudgetNudged) {
      state.softBudgetNudged = true;
      issueDirective(sink, "soft_budget", t("exec.soft_budget_converge"));
    }
    if (grew) {
      logger.diagnostic(
        "info",
        `Soft tool budget extended to ${state.softToolBudget} on progress`,
      );
      return false;
    }
  }
  // Служебные тулы плана — дешёвый способ честно закрыть шаг или
  // перепланировать. Ограниченная фора сверх бюджета, иначе модель не может
  // ни закрыть шаг, ни объяснить его статус.
  if (
    bookkeepingOnly &&
    state.toolCallsThisTurn <= state.softToolBudget + SOFT_BUDGET_BOOKKEEPING_GRACE
  ) {
    logger.diagnostic(
      "info",
      `Soft tool budget: bookkeeping grace (${state.toolCallsThisTurn}/${state.softToolBudget + SOFT_BUDGET_BOOKKEEPING_GRACE})`,
    );
    return false;
  }
  // Незавершённый план — отдельная страховка: после расширения на прогрессе
  // она должна работать, а не блокироваться тем же softBudgetNudged.
  if (
    planIncomplete &&
    !state.planBudgetExtended &&
    state.consecutiveFailedBatches < 3 &&
    state.softToolBudget < state.softToolBudgetCeiling
  ) {
    state.planBudgetExtended = true;
    state.softToolBudget = Math.min(
      state.softToolBudgetCeiling,
      state.toolCallsThisTurn + 8,
    );
    if (!state.softBudgetNudged) {
      state.softBudgetNudged = true;
      issueDirective(sink, "soft_budget", t("exec.soft_budget_converge"));
    }
    logger.diagnostic(
      "info",
      `Soft tool budget extended to ${state.softToolBudget} for pending plan`,
    );
    return false;
  }
  logger.diagnostic(
    "warn",
    `Soft tool budget reached (${state.toolCallsThisTurn}) — forcing final answer`,
  );
  return true;
}
