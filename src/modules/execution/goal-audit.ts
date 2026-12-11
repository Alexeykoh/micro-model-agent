// Подмешивание улики о цели в результат аудита (H05). Вынесено из
// `final-audit.ts` (правило 6: файл на лимите 300 строк).
import type { FinalAuditResult } from "./final-audit";
import type { GoalEvidence } from "./goal-verifier";
export type { GoalEvidence } from "./goal-verifier";

/**
 * Добавляет pending-критерии цели в результат аудита. Не меняет вердикт сам —
 * `passed` пересчитывается из расширенного списка, решение остаётся за
 * AuditGate (INV-22).
 */
export function withGoalEvidence(
  result: FinalAuditResult,
  evidence: GoalEvidence | undefined,
): FinalAuditResult {
  if (!evidence) return result;
  const lines = evidence.pending.map((c) => `goal: ${c}`);
  const pendingSteps = [...result.pendingSteps, ...lines];
  return {
    ...result,
    pendingSteps,
    passed: result.passed && lines.length === 0,
    goalEvidence: evidence,
    summary: lines.length ? `${result.summary}\n${lines.join("\n")}` : result.summary,
  };
}
