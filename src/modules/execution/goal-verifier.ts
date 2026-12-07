// Поставщик улики о цели (H05). НЕ принимает решение: финальный вердикт остаётся
// за AuditGate, порядок hallucination → critic → audit не меняется (INV-22).
// Сканер tests/arch/helpers/single-verification-path.ts запрещает здесь писать
// finalAnswerAccepted / stopReason / verdict-вызовы гейтов — файл проходит гвард.
import type { Goal, GoalStore } from "./goal-store";
import { errMsg } from "../../utils";

/** Улика: какие критерии цели подтверждены, какие нет, была ли деградация. */
export interface GoalEvidence {
  passed: string[];
  pending: string[];
  degraded?: string;
}

/** Диагностика fail-open верификатора цели (INV-15). */
export type GoalDiagnostic = (kind: "goal_verifier_degraded", cause: string) => void;

/** Улика из персистентной цели сессии (H05). */
export function goalEvidenceFor(
  store: GoalStore,
  sessionId: string,
  check: (criterion: string) => boolean,
  onDiagnostic?: GoalDiagnostic,
): GoalEvidence | undefined {
  return collectGoalEvidence(store.load(sessionId), check, onDiagnostic);
}

/**
 * Собирает улику по критериям цели. `check` — внешний источник фактов
 * (например, уже существующий StepVerifier); он не знает о гейтах.
 */
export function collectGoalEvidence(
  goal: Goal | null,
  check: (criterion: string) => boolean,
  onDiagnostic?: GoalDiagnostic,
): GoalEvidence {
  if (!goal) return { passed: [], pending: [] };
  try {
    const passed: string[] = [];
    const pending: string[] = [];
    for (const criterion of goal.criteria) {
      if (check(criterion)) passed.push(criterion);
      else pending.push(criterion);
    }
    return { passed, pending };
  } catch (e) {
    const cause = errMsg(e);
    onDiagnostic?.("goal_verifier_degraded", cause);
    return { passed: [], pending: [...goal.criteria], degraded: cause };
  }
}
