/**
 * Текстовый field-aware детектор: JSON-пары `"key": "value"` и присваивания
 * `key = "value"` / `key: "value"` для секретных и PII-полей.
 * Значение маскируется, ключ остаётся; идентификаторы и сравнения не трогаем.
 */
import type { DataPolicyConfig, Finding } from "../types";
import { fieldClassFor, isPolicyMask, normalizeFieldName } from "../field-rules";
import { looksSecret } from "./secrets";

const CODE_WORDS = new Set([
  "string",
  "number",
  "boolean",
  "bigint",
  "object",
  "symbol",
  "undefined",
  "null",
  "true",
  "false",
  "any",
  "unknown",
  "never",
  "void",
  "function",
  "process",
  "value",
]);

function looksPiiFieldValue(value: string): boolean {
  const v = value.trim();
  if (!v || isPolicyMask(v)) return false;
  if (CODE_WORDS.has(v.toLowerCase())) return false;
  if (/^[.$][\w$.]*$/.test(v)) return false;
  return v.length >= 2;
}

function secretFieldValue(value: string): boolean {
  const v = value.trim();
  if (!v || isPolicyMask(v)) return false;
  if (CODE_WORDS.has(v.toLowerCase())) return false;
  if (v.startsWith("process.env.") || v.includes("${")) return false;
  return looksSecret(v, true);
}

function findingFor(cls: "secret" | "pii", field: string, start: number, end: number): Finding {
  if (cls === "secret") {
    return { dataClass: "secret", kind: "secret:field", start, end, confidence: 1, redact: true };
  }
  return {
    dataClass: "pii",
    kind: `field:${normalizeFieldName(field)}`,
    start,
    end,
    confidence: 0.9,
    redact: true,
  };
}

/** Строки YAML/LDIF/PowerShell: `key: value`, `key:: base64`. */
const LINE_RE = /^[ \t]*(?:-\s+)?([A-Za-z_$][\w$.-]*)\s*(?:::|:)[ \t]+(\S[^\r\n]*)$/gmd;
const TYPE_WORDS = /^(?:string|number|boolean|bigint|object|symbol|unknown|any|never|void|null|undefined)\b/i;
const PROPERTY_ACCESS = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/;

function cleanLineValue(raw: string): string {
  return raw.trim().replace(/[,;]+$/, "");
}

/** Значение-выражение кода (`getPass()`, `this.x`, `string;`) — не литерал. */
function looksCodeValue(v: string): boolean {
  if (/^["'`[(|>!&*]/.test(v)) return true;
  if (/[()]|=>|\$\{|&&|\|\||===|!==/.test(v)) return true;
  if (TYPE_WORDS.test(v)) return true;
  if (PROPERTY_ACCESS.test(v)) return true;
  return /^(?:process\.env|import|require|function|new|await|this)\b/.test(v);
}

/** Литерал секрета после имени поля: один токен, не выражение. */
function labeledSecretValue(raw: string): string | undefined {
  const v = cleanLineValue(raw);
  if (!v || isPolicyMask(v)) return undefined;
  if (/\s/.test(v) || !/^[A-Za-z0-9_./+={}@:~$-]+$/.test(v)) return undefined;
  if (v.includes("${") || v.startsWith("$") || v.startsWith(".")) return undefined;
  if (CODE_WORDS.has(v.toLowerCase()) || /^(?:process|import|require|function|new|await|this)\./.test(v)) {
    return undefined;
  }
  return looksSecret(v, true) ? v : undefined;
}

/** Пары `key: value` без кавычек (YAML, LDIF, вывод PowerShell). */
function detectLineFields(
  text: string,
  config: DataPolicyConfig,
  covered: ReadonlyArray<[number, number]>,
): Finding[] {
  const out: Finding[] = [];
  let m: RegExpExecArray | null;
  while ((m = LINE_RE.exec(text)) !== null) {
    const key = m[1];
    const raw = m[2];
    const cls = fieldClassFor(key, config, key);
    if (!cls) continue;
    const span = m.indices?.[2];
    if (!span) continue;
    const value = cls === "secret" ? labeledSecretValue(raw) : cleanLineValue(raw);
    if (!value) continue;
    if (cls === "pii" && (!looksPiiFieldValue(value) || looksCodeValue(value))) continue;
    const lead = raw.length - raw.trimStart().length;
    const start = span[0] + lead;
    const end = start + value.length;
    if (covered.some(([s, e]) => start < e && s < end)) continue;
    out.push(findingFor(cls, key, start, end));
  }
  return out;
}

/** Находки по именам полей в тексте (JSON/код с литералами). */
export function detectFieldText(text: string, config: DataPolicyConfig): Finding[] {
  if (!text) return [];
  const out: Finding[] = [];
  const covered: Array<[number, number]> = [];
  // JSON: `"key": "value"` / `'key': 'value'`.
  const jsonRe = /(["'])([A-Za-z_$][\w$.-]*)\1\s*:\s*(["'])([^"'\n]{1,400})\3/gd;
  let m: RegExpExecArray | null;
  while ((m = jsonRe.exec(text)) !== null) {
    const key = m[2];
    const value = m[4];
    const cls = fieldClassFor(key, config, key);
    if (!cls) continue;
    if (cls === "secret" && !secretFieldValue(value)) continue;
    if (cls === "pii" && !looksPiiFieldValue(value)) continue;
    const span = m.indices?.[4];
    if (!span) continue;
    out.push(findingFor(cls, key, span[0], span[1]));
    covered.push([span[0], span[1]]);
  }
  // Присваивания/литералы в коде: `key = "value"`, `key: "value"`.
  const assignRe = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(===|!==|==|!=|=>|=|:)\s*(["'])([^"'\n]{1,400})\3/gd;
  while ((m = assignRe.exec(text)) !== null) {
    const op = m[2];
    if (op !== "=" && op !== ":") continue;
    const key = m[1];
    const value = m[4];
    const cls = fieldClassFor(key, config, key);
    if (!cls) continue;
    if (cls === "secret" && !secretFieldValue(value)) continue;
    if (cls === "pii" && !looksPiiFieldValue(value)) continue;
    const span = m.indices?.[4];
    if (!span) continue;
    if (covered.some(([s, e]) => span[0] >= s && span[1] <= e)) continue;
    out.push(findingFor(cls, key, span[0], span[1]));
  }
  out.push(...detectLineFields(text, config, covered));
  return out;
}
