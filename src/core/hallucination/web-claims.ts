/**
 * Проверка веб-обоснования числовых утверждений (ses_muwinhpk_2e69iq): 27B
 * собрала md-файл о велосипедах с ценами, которых не было ни на одной успешно
 * прочитанной странице (JS-шеллы/404). `checkUnverifiedOutput` ловит только
 * выдуманный *вывод программы*, а числовые «факты» из веба проходили молча.
 *
 * Детерминированно (без LLM): извлекаем из финального ответа денежные суммы
 * (числа с разделителями разрядов, десятичные с валютой рядом или просто 4+
 * цифр с валютой) и проверяем, что каждая встречается в тексте, реально
 * полученном сетевыми тулами. Части дат (6.12.2026, 12.2026) и дроби с 3+
 * знаками после разделителя (курс 0,036509) суммами не считаем. Не найдена →
 * одна ограниченная re-check итерация (recall-biased, как artifact/output-
 * проверки).
 */

import type { ClaimContradiction, ClaimToolEvidence } from "./success-claim";
import { unwrapUntrusted } from "../../tools/web-content";
import {
  CURRENCY_MARKER_RE,
  findDateSpans,
  findRateSpans,
  stripAmountSeparators,
} from "../api/evidence-normalize";

/** Сетевые тулы, чей успешный вывод считается «прочитанным из веба». */
const WEB_TOOLS = new Set(["web_fetch", "web_browse", "browser", "web_search"]);

/**
 * Число с разделителями разрядов (45 000 / 45,000), десятичная сумма (749,99)
 * или просто 4+ цифр.
 */
const NUMBER_RE = /(\d{1,3}(?:[ \u00A0\u202F,]\d{3})+|\d{1,3},\d{2}|\d{4,})/g;

/**
 * Даты и курсы теперь описаны в общем нормализаторе (`core/api/evidence-normalize`):
 * гейт, критик и индекс evidence обязаны глушить одни и те же фрагменты.
 * Локальные `normalizeDigits` оставлен реэкспорт-обёрткой для совместимости.
 */
export const normalizeDigits = stripAmountSeparators;

/**
 * Извлекает денежные суммы из текста. Группированное число (45 000) считается
 * суммой всегда; остальные (15000, 749,99) — только если рядом (±14 символов)
 * есть валютный маркер. Части даты (6.12.2026) и дроби (0,036509) не считаются
 * суммами даже рядом с валютой. Годы/IDs без валюты рядом не попадают.
 */
export function extractAmountClaims(text: string): string[] {
  const out = new Set<string>();
  const dates = findDateSpans(text);
  const fractions = findRateSpans(text);
  for (const m of text.matchAll(NUMBER_RE)) {
    const raw = m[0];
    const idx = m.index ?? 0;
    const end = idx + raw.length;
    if (dates.some((d) => idx >= d.start && end <= d.end)) continue;
    if (fractions.some((f) => idx >= f.start && end <= f.end)) continue;
    const grouped = /[ \u00A0\u202F,]\d{3}$/.test(raw);
    const around = text.slice(Math.max(0, idx - 14), Math.min(text.length, end + 14));
    if (!grouped && !CURRENCY_MARKER_RE.test(around)) continue;
    out.add(normalizeDigits(raw));
  }
  return [...out];
}

/**
 * Возвращает противоречие, если ответ заявляет денежные суммы, сетевые тулы
 * использовались, но ни одна сумма не встречается в их выводе.
 */
export function checkWebClaims(
  response: string,
  tools: ClaimToolEvidence[],
): ClaimContradiction | null {
  if (!response) return null;
  const claims = extractAmountClaims(response);
  if (claims.length === 0) return null;

  const fetched = tools.filter((t) => t.name && WEB_TOOLS.has(t.name) && t.ok !== false && t.text.trim());
  if (fetched.length === 0) return null; // веб не трогали — не наш класс
  // Рамка недоверенного контента снимается: в corpus нужны сами данные.
  const corpus = fetched.map((t) => normalizeDigits(unwrapUntrusted(t.text))).join("\n");

  const missing = claims.filter((c) => !corpus.includes(c));
  if (missing.length === 0) return null;
  return {
    tool: "web-grounding",
    snippet: `amount(s) absent from fetched pages: ${missing.slice(0, 3).join(", ")}`,
  };
}
