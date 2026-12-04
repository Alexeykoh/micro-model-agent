/**
 * H03 / INV-22: единый путь проверки хода.
 *
 * Карта ответственности — docs/agents/gate-responsibility-map.md. Сканер и
 * хелперы живут в ./helpers/single-verification-path.ts; здесь — только
 * фикстуры и проверки. Гейт входит в `bun test` и `bun run quality`.
 */
import { describe, expect, it } from "vitest";
import {
  callCount,
  findSecondPath,
  gateSequence,
  scanSrc,
} from "./helpers/single-verification-path";

describe("INV-22: один путь проверки хода", () => {
  // Чтение всего src на Windows при параллельном прогоне arch-тестов не укладывается в 5 с.
  it("финальные гейты идут в одном порядке и вызываются один раз", { timeout: 30000 }, () => {
    const loopGates = "src/core/agent/loop-gates.ts";
    const loopFinal = "src/core/agent/loop-final.ts";
    expect(gateSequence(loopGates), `порядок гейтов в ${loopGates}`).toEqual([
      "hallucinationGate",
      "criticGate",
      "auditGate",
    ]);
    expect(gateSequence(loopFinal), `порядок гейтов в ${loopFinal}`).toEqual([
      "criticGate",
      "auditGate",
    ]);
    const files = scanSrc();
    expect(callCount(files, "runFinalGates"), "единственный вызов runFinalGates в src").toBe(1);
    expect(callCount(files, "runForcedFinal"), "единственный вызов runForcedFinal в src").toBe(1);
  });

  // Тот же repo-wide scan: дефолтные 5 с не хватает под нагрузкой.
  it("в src нет второго пути проверки", { timeout: 30000 }, () => {
    expect(findSecondPath(scanSrc())).toEqual([]);
  });

  it("сканер падает на синтетическом втором пути", () => {
    const findings = findSecondPath([
      {
        path: "src/modules/execution/goal-verifier.ts",
        text: [
          'import type { AuditGate } from "../../core/agent/audit-gate";',
          "export class GoalVerifier {",
          "  constructor(private readonly auditGate: AuditGate) {}",
          "  async verify(state: LoopState): Promise<void> {",
          "    const verdict = await this.auditGate.evaluate({});",
          "    state.finalAnswerAccepted = true;",
          '    state.stopReason = "goal-reached";',
          "  }",
          "}",
          "export const deps = { finalAudit: () => Promise.resolve(null) };",
        ].join("\n"),
      },
    ]);
    expect(new Set(findings.map((f) => f.rule))).toEqual(
      new Set([
        "gate-evaluate",
        "acceptance-write",
        "audit-seam",
        "goal-decision",
        "stop-reason-write",
      ]),
    );
  });

  it("сканер падает на переименованные поля гейта и возврат GatesOutcome", () => {
    const findings = findSecondPath([
      {
        path: "src/modules/execution/goal-verifier-renamed.ts",
        text: [
          'import type { AuditGate } from "../../core/agent/audit-gate";',
          "export class GoalVerifierRenamed {",
          "  private readonly audit: AuditGate;",
          "  async verify(state: LoopState): Promise<GatesOutcome> {",
          "    const verdict = await this.audit.evaluate({});",
          '    state.stopReason = "goal-reached";',
          '    return { kind: "break" };',
          "  }",
          "}",
        ].join("\n"),
      },
    ]);
    expect(new Set(findings.map((f) => f.rule))).toEqual(
      new Set(["gate-evaluate", "goal-decision", "stop-reason-write"]),
    );
  });

  it("строка с // не прячет второй путь", () => {
    const findings = findSecondPath([
      {
        path: "src/modules/execution/goal-string-comment.ts",
        text: [
          'const note = "a//b"; state.finalAnswerAccepted = true; return { kind: "break" };',
        ].join("\n"),
      },
    ]);
    expect(new Set(findings.map((f) => f.rule))).toEqual(
      new Set(["acceptance-write", "goal-decision"]),
    );
  });

  it("regex-литерал с / и апострофом не прячет второй путь", () => {
    const findings = findSecondPath([
      {
        path: "src/modules/execution/goal-regex.ts",
        text: [
          'const clean = s.replace(/^\\//g, "-");',
          "const re = /Executable doesn't exist/i;",
          "state.finalAnswerAccepted = true;",
          'return { kind: "break" };',
        ].join("\n"),
      },
    ]);
    expect(new Set(findings.map((f) => f.rule))).toEqual(
      new Set(["acceptance-write", "goal-decision"]),
    );
  });

  it("поставщик улики collectGoalEvidence проходит гвард", () => {
    const findings = findSecondPath([
      {
        path: "src/modules/execution/goal-evidence.ts",
        text: [
          "export interface GoalEvidence { passed: boolean; pending: string[]; }",
          "export async function collectGoalEvidence(): Promise<GoalEvidence> {",
          '  return { passed: false, pending: ["criterion"] };',
          "}",
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });
});
