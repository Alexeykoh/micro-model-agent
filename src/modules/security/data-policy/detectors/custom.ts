/**
 * Пользовательские regex-детекторы (`security.dataPolicy.customRules`).
 * Битое правило не роняет классификацию: оно пропускается (fail-safe).
 */
import type { CustomRule, DataClass, Finding } from "../types";

/** Лимит текста для пользовательских правил (защита от тяжёлых regex). */
const MAX_CUSTOM_TEXT = 100_000;

function compile(rule: CustomRule): RegExp | null {
  try {
    const flags = rule.flags ?? "";
    const withGlobal = flags.includes("g") ? flags : `${flags}g`;
    return new RegExp(rule.pattern, withGlobal);
  } catch {
    return null;
  }
}

/** Находки кастомных правил в тексте. */
export function detectCustomRules(text: string, rules: readonly CustomRule[] | undefined): Finding[] {
  if (!text || !rules || rules.length === 0) return [];
  const slice = text.length > MAX_CUSTOM_TEXT ? text.slice(0, MAX_CUSTOM_TEXT) : text;
  const out: Finding[] = [];
  for (const rule of rules) {
    if (!rule || typeof rule.pattern !== "string" || typeof rule.name !== "string") continue;
    const re = compile(rule);
    if (!re) continue;
    const dataClass: DataClass = rule.dataClass ?? "pii";
    const confidence =
      typeof rule.confidence === "number" && Number.isFinite(rule.confidence)
        ? rule.confidence
        : 0.85;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      out.push({
        dataClass,
        kind: `custom:${rule.name}`,
        start: m.index,
        end: m.index + m[0].length,
        confidence,
        redact: true,
      });
    }
  }
  return out;
}
