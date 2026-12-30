/**
 * Текстовый field-aware детектор: JSON-пары `"key": "value"` и присваивания
 * `key = "value"` / `key: "value"` для секретных и PII-полей.
 * Значение маскируется, ключ остаётся; идентификаторы и сравнения не трогаем.
 */
import type { DataPolicyConfig, Finding } from "../types";
import { fieldClassFor, isPolicyMask, normalizeFieldName } from "../field-rules";
import { looksSecret, looksStrongSecretLiteral } from "./secrets";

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

/** Строки YAML/LDIF/PowerShell/env: `key: value`, `key:: base64`, `KEY=value`. */
const LINE_RE = /^[ \t]*(?:-\s+)?([\p{L}_$][\p{L}\p{N}_$.-]*)\s*(::|:|=)[ \t]*(\S[^\r\n]*)$/gmdu;
/** Метка на отдельной строке, значение — на следующей (формат «Логин:/Пароль:» в чате). */
const BLOCK_LINE_RE = /^[ \t]*(?:-\s+)?([\p{L}_$][\p{L}\p{N}_$.-]*)\s*(::|:|=)[ \t]*\r?\n[ \t]*(\S[^\r\n]*)$/gmdu;
const TYPE_WORDS = /^(?:string|number|boolean|bigint|object|symbol|unknown|any|never|void|null|undefined)\b/i;
const PROPERTY_ACCESS = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/;
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/;
const PLAIN_IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** AD-поля, для которых `Key=value` без кавычек — обычный формат выгрузки. */
const AD_LINE_FIELDS = new Set([
  "samaccountname",
  "userprincipalname",
  "distinguishedname",
  "objectguid",
  "objectsid",
  "displayname",
  "mailnickname",
  "memberof",
  "employeenumber",
  "cn",
]);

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
  return looksStrongSecretLiteral(v) ? v : undefined;
}

function collectLineFindings(
  re: RegExp,
  text: string,
  config: DataPolicyConfig,
  covered: ReadonlyArray<[number, number]>,
  out: Finding[],
): void {
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const key = m[1];
    const sep = m[2];
    const raw = m[3];
    // `password === confirmPassword`, `a == b`: это оператор сравнения, не литерал.
    if (sep === "=" && raw.startsWith("=")) continue;
    const cls = fieldClassFor(key, config, key);
    if (!cls) continue;
    const span = m.indices?.[3];
    if (!span) continue;
    const value = cls === "secret" ? labeledSecretValue(raw) : cleanLineValue(raw);
    if (!value) continue;
    if (cls === "pii") {
      if (!looksPiiFieldValue(value) || looksCodeValue(value)) continue;
      // `userName = alice` в коде — ссылка на переменную, не литерал. Для env
      // (`USER_NAME=alice`) и AD-полей (`sAMAccountName=jdoe`) формат штатный.
      const normKey = normalizeFieldName(key);
      if (
        sep === "=" &&
        PLAIN_IDENTIFIER.test(value) &&
        !ENV_KEY.test(key) &&
        !AD_LINE_FIELDS.has(normKey)
      ) {
        continue;
      }
    }
    const lead = raw.length - raw.trimStart().length;
    const start = span[0] + lead;
    const end = start + value.length;
    if (covered.some(([s, e]) => start < e && s < end)) continue;
    out.push(findingFor(cls, key, start, end));
  }
}

/** Пары `key: value` / `key=value` без кавычек (YAML, LDIF, PowerShell, env). */
function detectLineFields(
  text: string,
  config: DataPolicyConfig,
  covered: ReadonlyArray<[number, number]>,
): Finding[] {
  const out: Finding[] = [];
  collectLineFindings(LINE_RE, text, config, covered, out);
  collectLineFindings(BLOCK_LINE_RE, text, config, covered, out);
  return out;
}

/** Находки по именам полей в тексте (JSON/код с литералами). */
export function detectFieldText(text: string, config: DataPolicyConfig): Finding[] {
  if (!text) return [];
  const out: Finding[] = [];
  const covered: Array<[number, number]> = [];
  // JSON: `"key": "value"` / `'key': 'value'`; значение может содержать другой вид кавычек.
  const jsonRe = /(["'])([\p{L}_$][\p{L}\p{N}_$.-]*)\1\s*:\s*(["'])((?:(?!\3)[^\n]){1,400})\3/gdu;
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
  // JSON-массив строк: `"key": ["v1", "v2"]` — маскируем строковые элементы.
  const arrayRe = /(["'])([\p{L}_$][\p{L}\p{N}_$.-]*)\1\s*:\s*\[([^\]\n]{0,2000})\]/gdu;
  while ((m = arrayRe.exec(text)) !== null) {
    const key = m[2];
    const cls = fieldClassFor(key, config, key);
    const body = m[3];
    const bodyOffset = m.indices?.[3]?.[0];
    if (!cls || bodyOffset === undefined) continue;
    const itemRe = /(["'])((?:(?!\1)[^\n]){1,400})\1/gd;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(body)) !== null) {
      const value = im[2];
      if (cls === "secret" && !secretFieldValue(value)) continue;
      if (cls === "pii" && !looksPiiFieldValue(value)) continue;
      const span = im.indices?.[2];
      if (!span) continue;
      const start = bodyOffset + span[0];
      const end = bodyOffset + span[1];
      if (covered.some(([s, e]) => start < e && s < end)) continue;
      out.push(findingFor(cls, key, start, end));
      covered.push([start, end]);
    }
  }
  // Присваивания/литералы в коде: `key = "value"`, `key: "value"`.
  const assignRe = /(?<![\p{L}\p{N}_$.])([\p{L}_$][\p{L}\p{N}_$]*)\s*(===|!==|==|!=|=>|=|:)\s*(["'])((?:(?!\3)[^\n]){1,400})\3/gdu;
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
