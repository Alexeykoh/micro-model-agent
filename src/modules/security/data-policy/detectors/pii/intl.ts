/**
 * Международные PII-формы с высокой точностью (без контекстных догадок).
 *
 * US SSN: `AAA-GG-SSSS`; отсекаем недействительные area/group/serial, чтобы
 * `000-00-0000` и `123-45-6789`-подобный мусор не маскировались без нужды.
 */
import type { Finding } from "../../types";
import type { Range } from "../../normalize";
import { runRules, type PiiRule } from "./util";

const SSN_RE = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;

function ssnValid(raw: string): boolean {
  const [area, group, serial] = raw.split("-");
  const a = Number(area);
  if (a === 0 || a === 666 || a >= 900) return false;
  if (group === "00" || serial === "0000") return false;
  return true;
}

const INTL_RULES: readonly PiiRule[] = [
  {
    kind: "us-ssn",
    re: SSN_RE,
    confidence: 0.85,
    validate: ssnValid,
  },
];

/** Находки международных PII. */
export function detectIntlPii(text: string, excluded: readonly Range[]): Finding[] {
  if (!text) return [];
  return runRules(text, INTL_RULES, excluded);
}
