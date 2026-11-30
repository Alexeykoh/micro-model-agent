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
      "src/modules/execution/module.ts",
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

/**
 * Комментарии не исполняются: затираем их пробелами, сохраняя длины строк и
 * номера. Строки ('...', "...", `...`) не трогаем — `//` внутри строки не
 * комментарий (иначе `"a//b"; state.finalAnswerAccepted = true` прячет нарушение).
 */
export function stripComments(text: string): string {
  let out = "";
  let quote: "'" | '"' | "`" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        lineComment = false;
        out += ch;
      } else out += " ";
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        out += "  ";
        i++;
        blockComment = false;
      } else out += ch === "\n" || ch === "\r" ? ch : " ";
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i++;
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      out += "  ";
      i++;
      lineComment = true;
    } else if (ch === "/" && next === "*") {
      out += "  ";
      i++;
      blockComment = true;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
    } else out += ch;
  }
  return out;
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

/** Порядок evaluates по callee, без привязки к жёстко заданным именам полей. */
function gateSequence(rel: string): string[] {
  const code = stripComments(readFileSync(join(ROOT, rel), "utf-8"));
  return [...code.matchAll(/\b(\w+)\s*\??\.\s*evaluate\s*\(/g)].map((match) => match[1]);
}

/** Вызовы по callee; объявления `function name(` не считаем. */
function callCount(files: readonly ScanFile[], name: string): number {
  const calls = new RegExp(`\\b${name}\\s*\\(`, "g");
  const definitions = new RegExp(`function\\s+${name}\\s*\\(`, "g");
  return files.reduce((sum, file) => {
    const code = stripComments(file.text);
    return sum + (code.match(calls)?.length ?? 0) - (code.match(definitions)?.length ?? 0);
  }, 0);
}

describe("INV-22: один путь проверки хода", () => {
  it("финальные гейты идут в одном порядке и вызываются один раз", () => {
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
