/**
 * Хелперы гварда INV-22 (единый путь финального вердикта).
 * Карта ответственности: docs/agents/gate-responsibility-map.md.
 * Сканер работает по контракту, а не по именам локальных полей.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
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
 * `this.audit.evaluate()` ловится так же, как `inp.auditGate.evaluate()`.
 */
const GATE_CONTRACT_RE =
  /(?:from\s+["'][^"']*\/(?:audit|critic|hallucination)-gate["']|\b(?:AuditGate|CriticGate|HallucinationGate)\b)/;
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
    id: "new-audit-gate",
    pattern: /\bnew\s+AuditGate\s*\(/g,
    allowed: ["src/core/agent/loop-setup.ts"],
  },
  {
    id: "audit-seam",
    pattern: /\b(?:finalAudit|prepareFinalAudit|commitFinalAudit)\??\s*:/g,
    allowed: [
      "src/core/agent/audit-gate.ts",
      "src/core/agent/deps.ts",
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

const GOAL_MARKER_RE = /\b(?:GoalVerifier|goalVerifier|goal_verifier|goalGate)\b/;
/** Решения, которые Goal-верификатору запрещено принимать самому. */
const GOAL_DECISION_RE =
  /\bfinalAnswerAccepted\b|\brunFinalGates\b|\brunForcedFinal\b|\bstopReason\s*=|\bsuccess\s*:\s*true\b|\b\w*(?:audit|critic|hallucination)\w*\s*\??\.\s*evaluate\s*\(|\bkind\s*:\s*["'](?:break|continue|return)["']/gi;

/** `/` начинает regex-литерал, только если предыдущий значащий символ — не операнд. */
function canStartRegex(prev: string): boolean {
  return !prev || !/[\w$)\]"'`]/.test(prev);
}

/**
 * Комментарии затираются пробелами без сдвига номеров строк. Строки и
 * regex-литералы не трогаются: `//` внутри `"a//b"` или `/\//g` не комментарий.
 */
export function stripComments(text: string): string {
  let out = "";
  let quote: "'" | '"' | "`" | null = null;
  let lineComment = false;
  let blockComment = false;
  let inRegex = false;
  let regexClass = false;
  let lastCode = "";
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
    if (inRegex) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i++;
        continue;
      }
      if (ch === "[") regexClass = true;
      else if (ch === "]") regexClass = false;
      else if (ch === "/" && !regexClass) {
        inRegex = false;
        lastCode = "/";
        while (i + 1 < text.length && /[a-z]/i.test(text[i + 1])) out += text[++i];
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      lastCode = ch;
      out += ch;
    } else if (ch === "/" && next === "/") {
      out += "  ";
      i++;
      lineComment = true;
    } else if (ch === "/" && next === "*") {
      out += "  ";
      i++;
      blockComment = true;
    } else if (ch === "/" && canStartRegex(lastCode)) {
      inRegex = true;
      regexClass = false;
      lastCode = "/";
      out += ch;
    } else {
      out += ch;
      if (!/\s/.test(ch)) lastCode = ch;
    }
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

export function scanSrc(): ScanFile[] {
  const files: ScanFile[] = [];
  walk(SRC, files);
  return files;
}

/** Порядок evaluates по callee; посторонние `.evaluate(` игнорируются. */
export function gateSequence(rel: string): string[] {
  const code = stripComments(readFileSync(join(ROOT, rel), "utf-8"));
  return [...code.matchAll(/\b(\w+)\s*\??\.\s*evaluate\s*\(/g)]
    .map((match) => match[1])
    .filter((name) => /audit|critic|hallucination/i.test(name));
}

/** Вызовы по callee; объявления `function name(` не считаем. */
export function callCount(files: readonly ScanFile[], name: string): number {
  const calls = new RegExp(`\\b${name}\\s*\\(`, "g");
  const definitions = new RegExp(`function\\s+${name}\\s*\\(`, "g");
  return files.reduce((sum, file) => {
    const code = stripComments(file.text);
    return sum + (code.match(calls)?.length ?? 0) - (code.match(definitions)?.length ?? 0);
  }, 0);
}
