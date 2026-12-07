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

/** Сетевые тулы, чей успешный вывод считается «прочитанным из веба». */
const WEB_TOOLS = new Set(["web_fetch", "web_browse", "browser", "web_search"]);

/**
 * Число с разделителями разрядов (45 000 / 45,000), десятичная сумма (749,99)
 * или просто 4+ цифр.
 */
const NUMBER_RE = /(\d{1,3}(?:[ \u00A0\u202F,]\d{3})+|\d{1,3},\d{2}|\d{4,})/g;

/** Дата (6.12.2026 / 2026-12-06 / 12.2026): её части не являются суммами. */
const DATE_RE = /(?:\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?|\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{1,2}[-./]\d{4})/g;

/**
 * Дробь, а не сумма: 3+ знака после разделителя при нулевом целом (0,036) или
 * 4+ при ненулевом (1,2345). Ровно 3 знака при ненулевом целом (45,000) —
 * разряды: такая сумма по-прежнему извлекается. Lookahead запрещает только
 * следующую цифру: завершающие `. , ; )` и пробел дробь не отменяют, но дробь
 * не склеивается с более длинным рядом цифр.
 */
const FRACTION_RE = /(?<![\d.,])(?:0[.,]\d{3,}|[1-9]\d*[.,]\d{4,})(?!\d)/g;

/**
 * Цепочка через запятую (0,036509,123): подавляем все её части, не только дробь.
 * Первая группа — 4+ знаков, иначе это обычные разряды (1,234,567): такую сумму
 * глушить нельзя, иначе она перестанет верифицироваться (fail-open).
 */
const CHAIN_RE = /(?<![\d.,])(?:0[.,]\d{4,}|[1-9]\d*[.,]\d{4,})(?:,\d{3,})+/g;

/** Маркер валюты/суммы рядом с числом (для чисел без разрядочных разделителей). */
const CURRENCY_RE = /(руб|byn|б\.?\s?р|₽|\$|€|usd|eur|тыс|рублей|rub|\bbr\b)/i;

/** Убирает разделители разрядов и десятичную точку между цифрами при нормализации суммы. */
export function normalizeDigits(s: string): string {
  return s.replace(/[ \u00A0\u202F,]|(?<=\d)\.(?=\d)/g, "");
}

/**
 * Извлекает денежные суммы из текста. Группированное число (45 000) считается
 * суммой всегда; остальные (15000, 749,99) — только если рядом (±14 символов)
 * есть валютный маркер. Части даты (6.12.2026) и дроби (0,036509) не считаются
 * суммами даже рядом с валютой. Годы/IDs без валюты рядом не попадают.
 */
export function extractAmountClaims(text: string): string[] {
  const out = new Set<string>();
  const spans = (re: RegExp) => [...text.matchAll(re)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  const dates = spans(DATE_RE);
  const fractions = [...spans(FRACTION_RE), ...spans(CHAIN_RE)];
  for (const m of text.matchAll(NUMBER_RE)) {
    const raw = m[0];
    const idx = m.index ?? 0;
    const end = idx + raw.length;
    if (dates.some((d) => idx >= d.start && end <= d.end)) continue;
    if (fractions.some((f) => idx >= f.start && end <= f.end)) continue;
    const grouped = /[ \u00A0\u202F,]\d{3}$/.test(raw);
    const around = text.slice(Math.max(0, idx - 14), Math.min(text.length, end + 14));
    if (!grouped && !CURRENCY_RE.test(around)) continue;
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
