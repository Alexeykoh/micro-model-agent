// Check-контракт auto-advance (6JCFQ9): та же строгость, что у plan_step done.
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { findExistingFile } from "./auditor";
import { needsBehaviorEvidence, parseCheck, staticEvidenceForBehaviorStep } from "./plan-checks";
import type { PlanStep } from "./planner";

/**
 * Check-контракт шага для auto-advance: не закрываем шаг, чьё проверяемое имя
 * не подтверждено. `file-exists` на behavioral/UI-шаге — статика (нужен явный
 * done), `manual:` без note — не подтверждён, а ретроактивный baseline обязан
 * отличаться от текущего контента.
 */
export function checkContractHolds(baseDir: string, step: PlanStep): boolean {
  if (!step.check) return true;
  const parsed = parseCheck(step.check);
  if (!parsed) return true;
  if (parsed.kind === "manual") {
    if (!needsBehaviorEvidence(step)) return true;
    return String(step.note || "").trim().length > 0;
  }
  if (parsed.kind === "file") {
    const resolved = findExistingFile(baseDir, parsed.target, { mode: "suffix" });
    const satisfied = step.kind === "delete" ? resolved === null : resolved !== null;
    if (!satisfied) return false;
    if (step.kind !== "delete" && typeof step.checkBaseline === "string" && resolved) {
      try {
        const current = createHash("sha256").update(readFileSync(resolved)).digest("hex");
        if (current === step.checkBaseline) return false;
      } catch {
        return false;
      }
    }
    return staticEvidenceForBehaviorStep(parsed, step, step.id).blocked === null;
  }
  // AQC-2: императивные и поведенческие контракты проверяются только явным
  // `plan_step status=done` через `verifyCheckContract`.
  if (
    parsed.kind === "file-modified" ||
    parsed.kind === "command" ||
    parsed.kind === "http" ||
    parsed.kind === "browser" ||
    parsed.kind === "web-build"
  ) {
    return false;
  }
  return true;
}
