/**
 * Единый нормализатор фактов (спека 2026-12-07-evidence-handle, §3).
 *
 * Один источник правды для hallucination/web-claims, critic/web-evidence и
 * индекса evidence: даты и курсы не цены, `749\n,99 ƃ` и `749,99` — одна сумма.
 * Чистые функции, без ФС/логгера/LLM.
 */

/** Полуинтервальный диапазон совпадения в исходной строке. */
export interface Span {
  start: number;
  end: number;
}

/** Результат разбора суммы: каноническое число, валюта и исходный фрагмент. */
export interface ParsedAmount {
  value: string;
  currency?: string;
  raw: string;
}

/** NFKC → удаление форматных символов → свёртка пробелов → trim. */
export function normalizeFactText(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
}

/**
 * Маркер валюты рядом с числом. `\p{L}` вместо `\b`: JS-граница слова не знает
 * кириллицу, поэтому `бр` в «брокер» не должно считаться валютой.
 */
const CURRENCY_RE = /(?<!\p{L})(?:BYN|RUB|USD|EUR|бр|Br|ƃ|₽|руб\p{L}*|\$|€)(?!\p{L})/iu;

/**
 * Маркер «суммы рядом» для гейта: исторический набор (`тыс`, `б. р`) сохранён
 * дословно, чтобы поведение `extractAmountClaims` не изменилось.
 */
export const CURRENCY_MARKER_RE = /(руб|byn|б\.?\s?р|₽|\$|€|usd|eur|тыс|рублей|rub|\bbr\b)/i;

/** Канонический код валюты по маркеру в тексте. */
export function currencyOf(text: string): string | undefined {
  const match = CURRENCY_RE.exec(normalizeFactText(text));
  if (!match) return undefined;
  const token = match[0].toLowerCase();
  if (token === "ƃ" || token === "бр" || token === "br" || token === "byn") return "BYN";
  if (token === "₽" || token.startsWith("руб") || token === "rub") return "RUB";
  if (token === "$" || token === "usd") return "USD";
  if (token === "€" || token === "eur") return "EUR";
  return undefined;
}

/** Число с разрядами/дробью, возможно с пробелом перед десятичным разделителем. */
const NUMBER_RE = /(?<![\d.,])\d{1,3}(?:[ ,]\d{3})+(?:\s*[.,]\s*\d+)?|\d+(?:\s*[.,]\s*\d+)?/g;

/** Канонизация: разряды убираются, десятичный разделитель становится `.`. */
function canonicalNumber(token: string): string {
  const text = token.trim();
  const commas = (text.match(/,/g) ?? []).length;
  const dots = (text.match(/\./g) ?? []).length;
  if (commas > 1) return text.replace(/,/g, "");
  if (dots > 1) return text.replace(/\./g, "");
  const separator = Math.max(text.lastIndexOf(","), text.lastIndexOf("."));
  if (separator < 0) return text.replace(/[ ,]/g, "");
  const integer = text.slice(0, separator).replace(/[ ,]/g, "");
  const fraction = text.slice(separator + 1).replace(/[ ,]/g, "");
  // `45,000` — разряды, а не дробь: 3 знака при целом из 1–3 цифр.
  if (fraction.length === 3 && integer.length >= 1 && integer.length <= 3) {
    return integer + fraction;
  }
  return `${integer || "0"}.${fraction}`;
}

/** Разбор суммы: `749\n,99 ƃ` → `{ value: "749.99", currency: "BYN", raw }`. */
export function parseAmount(raw: string): ParsedAmount {
  const normalized = normalizeFactText(raw);
  const currency = currencyOf(normalized);
  const numeric = normalized.replace(CURRENCY_RE, " ");
  // NUMBER_RE — модульный с флагом g: без сброса lastIndex второй вызов
  // начинает с середины строки и теряет число.
  NUMBER_RE.lastIndex = 0;
  const match = NUMBER_RE.exec(numeric);
  if (!match) return { raw, value: "" };
  const value = canonicalNumber(match[0]);
  return currency ? { value, currency, raw } : { value, raw };
}

/** Дата (6.12.2026 / 2026-12-06 / 12.2026): её части не являются суммами. */
const DATE_RE = /(?:\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?|\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{1,2}[-./]\d{4})/g;

function spans(text: string, re: RegExp): Span[] {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  return [...text.matchAll(global)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
}

/** Диапазоны дат в тексте — чтобы гейт не считал их частями сумм. */
export function findDateSpans(text: string): Span[] {
  return spans(text, DATE_RE);
}

/** Дата ли это (целый фрагмент или его часть). */
export function isDateLike(text: string): boolean {
  return findDateSpans(normalizeFactText(text)).length > 0;
}

/**
 * Курс, а не сумма: 3+ знака при нулевом целом или 4+ при ненулевом;
 * цепочка через запятую (`0,036509,123`) глушится целиком. Ровно 3 знака при
 * ненулевом целом (`45,000`) — разряды, такую сумму глушить нельзя.
 */
const RATE_RE = /(?<![\d.,])(?:0[.,]\d{3,}|[1-9]\d*[.,]\d{4,})(?:[.,]\d{3,})*(?!\d)/g;

/** Диапазоны курсов в тексте. */
export function findRateSpans(text: string): Span[] {
  return spans(text, RATE_RE);
}

/** Курс ли это (целый фрагмент или его часть). */
export function isRateLike(text: string): boolean {
  return findRateSpans(normalizeFactText(text)).length > 0;
}

/** Прежний `normalizeDigits`: глобальная свёртка разделителей для corpus-сверки. */
export function stripAmountSeparators(text: string): string {
  return text.replace(/[ \u00A0\u202F,]|(?<=\d)\.(?=\d)/g, "");
}

/** Прежний `claimWindow`: окно вокруг суммы для выдержки критика. */
export function amountWindow(full: string, claim: string, radius = 100): string {
  const digits = claim.replace(/\D/g, "");
  if (!digits) return "";
  const pattern = digits.split("").join("[ \\u00A0\\u202F,.]*");
  const match = new RegExp(`(?<!\\d)${pattern}(?!\\d)`).exec(full);
  if (!match) return "";
  const start = Math.max(0, match.index - radius);
  const end = Math.min(full.length, match.index + match[0].length + radius);
  return full.slice(start, end).trim();
}
