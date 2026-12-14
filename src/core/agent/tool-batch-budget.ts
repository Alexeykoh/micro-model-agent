/** BCP-3 / KE5QXH: мягкий бюджет вызовов тулов на ход. */
import { t } from "../../i18n/index";
import type { Logger } from "../../logger/app-logger";
import type { LoopState } from "./loop-state";
import { issueDirective, type DirectiveSink } from "./directives";
import {
  SOFT_BUDGET_CEILING_ABSOLUTE_MAX,
  SOFT_BUDGET_CEILING_RATIO,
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
): boolean {
  if (!softBudgetDue(state)) return false;
  if (progressed && state.softToolBudget < state.softToolBudgetCeiling) {
    state.softToolBudget = Math.min(state.softToolBudgetCeiling, state.toolCallsThisTurn);
    if (!state.softBudgetNudged) {
      state.softBudgetNudged = true;
      issueDirective(sink, "soft_budget", t("exec.soft_budget_converge"));
    }
    logger.diagnostic(
      "info",
      `Soft tool budget extended to ${state.softToolBudget} on progress`,
    );
    return false;
  }
  // Незавершённый план — это не топтание: один неудачный/заблокированный батч
  // (упавший тест, LSP-лаг) не должен обрывать длинную задачу на середине.
  // Даём ещё 8 вызовов, но только пока фейлы не серийные и есть куда расти.
  if (
    planIncomplete &&
    !state.softBudgetNudged &&
    state.consecutiveFailedBatches < 3 &&
    state.softToolBudget < state.softToolBudgetCeiling
  ) {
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
