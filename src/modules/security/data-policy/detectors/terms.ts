/**
 * Exact-data-match детектор (`security.dataPolicy.sensitiveTerms`):
 * маскирует точные вхождения терминов (имена, внутренние id, названия проектов)
 * без учёта регистра, с Unicode-границами слова.
 */
import type { Finding } from "../types";

const MAX_TERMS = 256;
const MIN_TERM_LEN = 3;
const MAX_TERM_LEN = 200;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Находки exact-match терминов в тексте. */
export function detectTerms(text: string, terms: readonly string[] | undefined): Finding[] {
  if (!text || !terms || terms.length === 0) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const raw of terms.slice(0, MAX_TERMS)) {
    const term = String(raw ?? "").trim();
    if (term.length < MIN_TERM_LEN || term.length > MAX_TERM_LEN) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let re: RegExp;
    try {
      re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(term)}(?![\\p{L}\\p{N}_])`, "giu");
    } catch {
      continue;
    }
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      out.push({
        dataClass: "pii",
        kind: "term",
        start: m.index,
        end: m.index + m[0].length,
        confidence: 0.95,
        redact: true,
      });
    }
  }
  return out;
}
