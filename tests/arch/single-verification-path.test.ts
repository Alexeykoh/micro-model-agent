/**
 * H03 / INV-22: единый путь проверки хода.
 *
 * Карта ответственности — docs/agents/gate-responsibility-map.md. Здесь стережём
 * структуру по контракту, а не по именам полей: гейты вызываются только из
 * loop-gates/loop-final, принятие ответа пишется только в разрешённых точках,
 * а будущий Goal-верификатор остаётся поставщиком улики для AuditGate, а не
 * вторым владельцем вердикта. Тест входит в `bun test` и `bun run quality`.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const SRC = join(ROOT, "src");
const FILE_RE = /\.(ts|tsx|js|mjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage"]);

export interface ScanFile {
  /** Репо-относительный путь с прямыми слешами. */
  path: string;
  text: string;
}

export interface Finding {
  path: string;
  line: number;
  rule: string;
  source: string;
}

interface Rule {
  id: string;
  pattern: RegExp;
  allowed: readonly string[];
  /** Правило действует только на файлы, связанные с контрактом гейта. */
  contract?: RegExp;
}

/**
 * Признак контракта гейта: импорт модуля гейта, тип гейта или его создание.
 * Ищем по контракту, а не по имени локального поля — `this.audit.evaluate()`
 * должен ловиться так же, как `inp.auditGate.evaluate()`.
 */
const GATE_CONTRACT_RE =
  /(?:from\s+["'][^"']*\/(?:audit|critic|hallucination)-gate["']|\b(?:AuditGate|CriticGate|HallucinationGate)\b)/;
/** Любой вызов `.evaluate(` у receiver'а, если файл связан с контрактом гейта. */
const ANY_EVALUATE_RE = /\b\w+\s*\??\.\s*evaluate\s*\(/g;

/** Где живут точки принятия решения. Дополнять только вместе с картой. */
const RULES: readonly Rule[] = [
  {
    id: "gate-evaluate",
    pattern: ANY_EVALUATE_RE,
    contract: GATE_CONTRACT_RE,
    allowed: ["src/core/agent/loop-gates.ts", "src/core/agent/loop-final.ts"],
  },
  {
    id: "acceptance-write",
    pattern: /\bfinalAnswerAccepted\s*=\s*true\b/g,
    allowed: [
      "src/core/agent/hallucination-gate.ts",
      "src/core/agent/loop-gates.ts",
      "src/core/agent/turn-output.ts",
    ],
  },
  {
    id: "audit-seam",
    pattern: /\bnew\s+AuditGate\s*\(|\b(?:finalAudit|prepareFinalAudit|commitFinalAudit)\??\s*:/g,
    allowed: [
      "src/core/agent/audit-gate.ts",
      "src/core/agent/deps.ts",
      "src/core/agent/loop-setup.ts",
      "src/core/bootstrap/agent-phase.ts",
      "src/core/bootstrap/session-runner-wiring.ts",
    ],
  },
  {
    id: "stop-reason-write",
    pattern: /\bstopReason\s*=\s*[^=]/g,
    allowed: ["src/core/agent/loop-final.ts", "src/core/agent/loop-llm.ts"],
  },
  {
    id: "record-final",
    pattern: /\brecordFinalAnswer\s*\(/g,
    allowed: ["src/core/agent/loop-final.ts", "src/core/agent/turn-output.ts"],
  },
];

/** Признак будущего Goal-верификатора: по имени файла или идентификатору. */
const GOAL_MARKER_RE = /\b(?:GoalVerifier|goalVerifier|goal_verifier|goalGate)\b/;
/**
 * Решения, которые Goal-верификатору запрещено принимать самому:
 * через любое имя гейта, через GatesOutcome и через состояние останова.
 */
const GOAL_DECISION_RE =
  /\bfinalAnswerAccepted\b|\brunFinalGates\b|\brunForcedFinal\b|\bstopReason\s*=|\bsuccess\s*:\s*true\b|\b\w*(?:audit|critic|hallucination)\w*\s*\??\.\s*evaluate\s*\(|\bkind\s*:\s*["'](?:break|continue|return)["']/gi;

/** Комментарии не исполняются: затираем их, сохраняя длины строк и номера. */
export function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, (m) => m.replace(/[^\n]/g, " "));
}

/** Чистый сканер: пригоден и для репо, и для синтетических фикстур. */
export function findSecondPath(files: readonly ScanFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const code = stripComments(file.text);
    const isGoal = GOAL_MARKER_RE.test(code) || /goal/i.test(file.path);
    const lines = code.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const source = lines[i];
      for (const rule of RULES) {
        if (rule.contract && !rule.contract.test(code)) continue;
        if (rule.allowed.includes(file.path)) continue;
        for (const _match of source.matchAll(rule.pattern)) {
          findings.push({ path: file.path, line: i + 1, rule: rule.id, source: source.trim() });
        }
      }
      if (isGoal) {
        for (const _match of source.matchAll(GOAL_DECISION_RE)) {
          findings.push({ path: file.path, line: i + 1, rule: "goal-decision", source: source.trim() });
        }
      }
    }
  }
  return findings;
}

function walk(dir: string, files: ScanFile[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), files);
      continue;
    }
    if (!entry.isFile() || !FILE_RE.test(entry.name)) continue;
    const full = join(dir, entry.name);
    files.push({
      path: relative(ROOT, full).replace(/\\/g, "/"),
      text: readFileSync(full, "utf-8"),
    });
  }
}

function scanSrc(): ScanFile[] {
  const files: ScanFile[] = [];
  walk(SRC, files);
  return files;
}

function gateSequence(rel: string): string[] {
  const text = readFileSync(join(ROOT, rel), "utf-8");
  return [...text.matchAll(/\b(hallucinationGate|criticGate|auditGate)\.evaluate\s*\(/g)].map(
    (match) => match[1],
  );
}

function awaitCount(files: readonly ScanFile[], name: string): number {
  const pattern = new RegExp(`\\bawait\\s+${name}\\s*\\(`, "g");
  return files.reduce((sum, file) => sum + (file.text.match(pattern)?.length ?? 0), 0);
}

describe("INV-22: один путь проверки хода", () => {
  it("финальные гейты идут в одном порядке и вызываются один раз", () => {
    expect(gateSequence("src/core/agent/loop-gates.ts")).toEqual([
      "hallucinationGate",
      "criticGate",
      "auditGate",
    ]);
    expect(gateSequence("src/core/agent/loop-final.ts")).toEqual(["criticGate", "auditGate"]);
    const files = scanSrc();
    expect(awaitCount(files, "runFinalGates")).toBe(1);
    expect(awaitCount(files, "runForcedFinal")).toBe(1);
  });

  it("в src нет второго пути проверки", () => {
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
