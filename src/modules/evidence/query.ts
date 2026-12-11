/**
 * Детерминированный ранкинг фактов по вопросу (INV-EH-5, §2.3 спеки).
 * Ни LLM, ни ФС, ни пути: на входе уже проиндексированная страница.
 */
import type { EvidenceFact, EvidenceIndex } from "../../core/api/evidence";
import { currencyOf, normalizeFactText } from "../../core/api/evidence-normalize";

const DEFAULT_TOP_K = 10;
const MAX_RESULTS = 20;
const PRICE_WORDS = new Set([
  "цена",
  "цены",
  "ценов",
  "стоимость",
  "price",
  "prices",
  "сколько",
  "стоит",
  "стоить",
]);

/** Заголовок последней секции, предшествующей строке факта. */
function sectionTitleFor(index: EvidenceIndex, line: number): string {
  let title = "";
  for (const section of index.sections) {
    if (section.line > line) break;
    title = section.title.toLowerCase();
  }
  return title;
}

/**
 * Топ-K фактов по вопросу. По умолчанию возвращаются только `kind: "price"`:
 * рейтинги, проценты, счётчики отзывов и цены чужих товаров остаются в индексе,
 * но не попадают в ответ модели. Счёт: ценовое слово → валюта → число → слова
 * заголовка → слова исходного фрагмента/окна. Равный счёт решается порядком якоря.
 */
export function queryEvidence(
  index: EvidenceIndex,
  question: string,
  topK: number = DEFAULT_TOP_K,
): EvidenceFact[] {
  const query = normalizeFactText(question).toLowerCase();
  if (!query) return [];
  const words = query.split(/\s+/).filter((word) => word.length > 2);
  const wantsPrice = words.some((word) => PRICE_WORDS.has(word) || word.startsWith("цен"));
  const wantedCurrency = currencyOf(query);
  const numbers = query.match(/\d+(?:[.,]\d+)?/g)?.map((n) => n.replace(",", ".")) ?? [];
  const limit = Math.min(Math.max(1, topK), MAX_RESULTS);

  return index.facts
    .filter((fact) => fact.kind === "price")
    .map((fact, position) => {
      let score = 0;
      if (wantsPrice) score += 4;
      if (wantedCurrency && fact.currency === wantedCurrency) score += 3;
      if (numbers.some((n) => n === fact.value || fact.value.startsWith(n))) score += 3;
      const title = sectionTitleFor(index, fact.line);
      if (title && words.some((word) => title.includes(word))) score += 2;
      if (words.some((word) => fact.raw.toLowerCase().includes(word))) score += 1;
      if (words.some((word) => fact.context.toLowerCase().includes(word))) score += 1;
      return { fact, score, position };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.position - b.position)
    .slice(0, limit)
    .map((entry) => entry.fact);
}
