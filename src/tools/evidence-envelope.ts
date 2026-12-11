/**
 * Компактный конверт `web_fetch` для модели (Evidence Handle, волна 2).
 *
 * Вместо пути к сохранённой странице и `read_file(offset=…)` модель получает
 * непрозрачный хендл, индекс фактов с якорями и явный следующий шаг. Полный
 * текст остаётся внутри процесса для гейтов — в конверт он не попадает.
 */
import type { EvidenceIndex } from "../core/api/evidence";
import { findDateSpans } from "../core/api/evidence-normalize";

/** Сколько строк превью показывать модели. */
export const EVIDENCE_PREVIEW_LINES = 12;
/** Кап одной строки превью/summary, чтобы конверт оставался компактным. */
const FRAGMENT_CHARS = 180;
/** Сколько якорей перечислять в индексе. */
const ANCHORS_SHOWN = 3;

export interface EvidenceEnvelopeInput {
  url: string;
  cleaned: string;
  index: EvidenceIndex | null;
  fullLines: number;
  truncated: boolean;
}

/**
 * Вырезает из недоверенного фрагмента подсказки старого контракта: страница
 * не должна вернуть модели `read_file(` или путь просто потому, что так
 * написано в её тексте.
 */
function safeFragment(text: string): string {
  return text
    .replace(/read_file\s*\(/gi, "read(file)")
    .replace(/offset\s*=/gi, "offset:")
    .replace(/tmp\/web-pages/gi, "saved pages")
    .replace(/download_file/gi, "download(file)")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FRAGMENT_CHARS);
}

/** Первые 1–2 непустые строки страницы — описание, а не инструкция. */
function summaryOf(cleaned: string): string {
  const lines = cleaned
    .split("\n")
    .map((line) => safeFragment(line))
    .filter(Boolean)
    .slice(0, 2);
  return lines.length > 0 ? lines.join(" · ") : "(empty page)";
}

/** Строка индекса: счётчики и первые якоря с каноническими значениями. */
function indexLine(index: EvidenceIndex | null, cleaned: string): string {
  if (!index) return "index: unavailable";
  const sections = index.sections
    .slice(0, ANCHORS_SHOWN)
    .map((s) => `${s.anchor} ${safeFragment(s.title)}`)
    .join(", ");
  const prices = index.facts
    .slice(0, ANCHORS_SHOWN)
    .map((f) => `${f.anchor} ${f.value}${f.currency ? ` ${f.currency}` : ""}`)
    .join(", ");
  const dates = cleaned.split("\n").filter((line) => findDateSpans(line).length > 0).length;
  return [
    `index: sections=${index.sections.length}${sections ? ` (${sections})` : ""}`,
    `prices=${index.facts.length}${prices ? ` (${prices})` : ""}`,
    `dates=${dates}`,
  ].join(", ");
}

/** Сборка конверта: всё, что видит модель, помещается в рамку untrusted. */
export function buildEvidenceEnvelope(input: EvidenceEnvelopeInput): string {
  const { url, cleaned, index, fullLines, truncated } = input;
  const allLines = cleaned.split("\n");
  const preview = allLines.slice(0, EVIDENCE_PREVIEW_LINES).map(safeFragment);
  const shown = preview.length;
  const more = allLines.length - shown;
  if (more > 0) preview.push(`... (${more} more lines)`);
  const degraded = !index || index.totalLines < fullLines || truncated;
  const lines = [
    `handle: ${index?.handle ?? "(none)"}`,
    `source: ${url}`,
    `summary: ${summaryOf(cleaned)}`,
    indexLine(index, cleaned),
    `preview:\n${preview.join("\n")}`,
    `coverage: indexed=${index?.totalLines ?? 0}, shown=${shown}/${fullLines}, degraded=${degraded}`,
  ];
  if (index) lines.push(`next: evidence_query(handle, "ваш вопрос")`);
  else lines.push("next: (no evidence index — re-fetch after enabling the evidence module)");
  return lines.join("\n");
}
