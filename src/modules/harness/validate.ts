// Точка входа структурной проверки харнесса (H18.4, спека
// docs/specs/2026-12-01-harness-inspect-design.md §5.3/§5.4/§6/§8).
//
// `validateHarness` — чистая функция: источники приходят снаружи, диск не
// читается (кроме инъекции `fileExists`), сеть и bootstrap не вызываются.
// `ok` = нет проваленных error-проверок; предупреждения законны (§6, exit 0).
import { existsSync } from "node:fs";
import { blockChecks, configChecks, systemChecks, toolChecks } from "./validate-live";
import { agentsMdChecks, memoryChecks } from "./validate-files";
import { skillChecks } from "./validate-skills";
import {
  HARNESS_VALIDATE_SCHEMA,
  type HarnessCheck,
  type HarnessProblem,
  type HarnessValidateDeps,
  type HarnessValidateInput,
  type HarnessValidateReport,
} from "./validate-types";

export { HARNESS_VALIDATE_SCHEMA } from "./validate-types";
export type {
  HarnessCheck,
  HarnessCheckSeverity,
  HarnessCheckStatus,
  HarnessIssue,
  HarnessProblem,
  HarnessTextParams,
  HarnessValidateDeps,
  HarnessValidateInput,
  HarnessValidateReport,
  ValidateAgentsMdInput,
  ValidateConfigKeyInput,
  ValidateMemoryInput,
  ValidateSkillInput,
  ValidateSystemInput,
  ValidateToolInput,
} from "./validate-types";

function problemList(checks: readonly HarnessCheck[]): HarnessProblem[] {
  const problems: HarnessProblem[] = [];
  for (const check of checks) {
    for (const issue of check.issues ?? []) {
      problems.push({
        file: issue.file,
        ...(issue.line !== undefined ? { line: issue.line } : {}),
        rule: check.id,
        message: issue.message,
        fix: issue.fix,
      });
    }
  }
  return problems;
}

/** Все проверки §8 плюс источники скиллов/AGENTS.md/памяти (задача H18.4). */
export function validateHarness(
  input: HarnessValidateInput,
  deps: HarnessValidateDeps = {},
): HarnessValidateReport {
  const exists = deps.fileExists ?? existsSync;
  const checks: HarnessCheck[] = [
    ...configChecks(input),
    ...systemChecks(input),
    ...blockChecks(input),
    ...toolChecks(input),
    ...skillChecks(input, exists),
    ...agentsMdChecks(input, exists),
    ...memoryChecks(input),
  ];
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) summary[check.status]++;
  return {
    schema: HARNESS_VALIDATE_SCHEMA,
    ok: summary.fail === 0,
    checks,
    problems: problemList(checks),
    summary,
  };
}
