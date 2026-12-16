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
  return out;
}
