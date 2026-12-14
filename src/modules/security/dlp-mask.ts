/**
 * Маски DLP/логов, которые нельзя принимать за реальные данные.
 *
 * Модель видит `[REDACTED]`/`[SECRET]` вместо секрета и может решить, что это
 * содержимое файла: в ses_mxnd03w6 `.env` был записан как `AUTH_TOKEN=[REDACTED]`
 * и развёртывание упало с INVALID_AUTH_TOKEN. Маска — это скрытое значение,
 * а не то, что нужно писать в файл.
 */
const MASK_RE = /\[(?:REDACTED|SECRET|DLP(?::[a-z-]+)?)\]|‹SECRET(?::[0-9a-f]+)?›/i;

/** True, если в тексте есть маска скрытого значения. */
export function containsDlpMask(text: string): boolean {
  return MASK_RE.test(text);
}

/** Все строковые значения аргументов (включая вложенные), без ключей. */
export function collectStringArgs(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringArgs(item, out, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStringArgs(item, out, depth + 1);
    }
  }
  return out;
}
