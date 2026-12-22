/**
 * Детектор секретов для DLP-egress.
 *
 * Форма находки: `start`/`end` — диапазон значения. Идентификатор (`API_KEY=`,
 * `Authorization:`) остаётся в тексте → маска сохраняет структуру строки
 * (INV-S2).
 *
 * Паттерны и `looksSecret` живут в `secret-patterns.ts` (порог 300 строк).
 */
import type { Finding } from "../types";
import {
  PATTERNS,
  looksSecret,
  looksStrongSecretLiteral,
  secretPreview,
} from "./secret-patterns";

export { looksSecret, looksStrongSecretLiteral, secretPreview };

/** Явные секреты в URL (`?token=sk-…`, `user:pass@`): URL-исключение здесь не
 * применяется — иначе секрет в ссылке/connection string не маскировался бы. */
export function detectSecrets(text: string): Finding[] {
  const findings: Finding[] = [];
  if (!text) return findings;
  for (const p of PATTERNS) {
    // Флаг `d` (hasIndices) — точные смещения группы, без угадывания по подстроке.
    const re = new RegExp(p.re.source, `${p.re.flags}d`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const raw = m[p.valueGroup] ?? m[0];
      const span = m.indices?.[p.valueGroup];
      const start = span ? span[0] : m.index;
      const end = span ? span[1] : m.index + raw.length;
      // Форма значения решает: `password === confirmPassword` — не секрет.
      if (p.validate) {
        if (!p.validate(raw)) continue;
      } else if (p.kind === "secret:key" && !looksSecret(raw, p.quoted)) {
        continue;
      }
      findings.push({
        dataClass: "secret",
        kind: p.kind,
        start,
        end,
        confidence: 1,
        redact: true,
      });
    }
  }
  return findings;
}
