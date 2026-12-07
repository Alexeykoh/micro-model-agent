/**
 * Построение индекса страницы (INV-EH-3/4): секции по заголовкам, факты по
 * суммам. Якоря позиционные и стабильны для одного hash — индекс не зависит от
 * времени, только от порядка строк.
 *
 * Каждый факт несёт `context` — нормализованное окно исходного текста вокруг
 * числа. Оно захватывает имя продавца/товара рядом с ценой, чтобы модель не
 * перечитывала рендеренную страницу через browser/curl. `raw` при этом не
 * трогается. Мусор (рейтинг, процент, отзывы, чужие товары) остаётся в индексе
 * с не-`price` kind, но `query` его не возвращает.
 */
import type { EvidenceFact, EvidenceIndex, EvidenceSection } from "../../core/api/evidence";
import {
  currencyOf,
  findDateSpans,
  findRateSpans,
  isDateLike,
  isRateLike,
  normalizeFactText,
  parseAmount,
} from "../../core/api/evidence-normalize";
import { makeHandle } from "./store";

const MAX_FACTS = 500;
/**
 * Окно вокруг факта: ±350 символов. На карточках маркетплейсов имя продавца
 * лежит на расстоянии нескольких строк от цены — узкое окно заставляет модель
 * уходить в браузер за «дословными фрагментами» (ses_mxd4r8xl).
 */
const CONTEXT_RADIUS = 350;

/** Число с разрядами или дробью; пробел перед разделителем — разорванный перенос. */
const AMOUNT_RE = /(?<![\d.,])\d{1,3}(?:[ ,]\d{3})+(?:\s*[.,]\d+)?|\d+(?:\s*[.,]\d+)?/g;

/** Слова, превращающие число в рейтинг или счётчик отзывов. */
const REVIEW_RE = /отзыв|оценк|рейтинг|звезд|балл|★/i;
/** Процент: `%` сразу после числа или знак минуса перед ним (`–7%`). */
const PERCENT_AFTER_RE = /^\s*%/;
const PERCENT_BEFORE_RE = /[–—-]\s*$/;
/** Секции с чужими товарами: их цены — не цены основного товара. */
const OTHER_SECTION_RE = /аксессуар|похож|друг|сопутств|рекоменд|similar|accessor|also bought/i;
/** Признаки чужого товара в строке, если секции на странице нет. */
const OTHER_ITEM_RE = /аксессуар|чехол|наушник|часы|браслет|кабель|заряд|hoco/gi;

interface LogicalLine {
  /** Нормализованный текст строки (для поиска). */
  text: string;
  /** Исходный текст, включая присоединённую строку с разорванным числом. */
  raw: string;
  line: number;
}

/** Склеиваем `749` + `\n,99 ƃ` в одну логическую строку, сохраняя raw. */
function logicalLines(text: string): LogicalLine[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: LogicalLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    const previous = out[out.length - 1];
    if (previous && /^[.,]\s*\d/.test(trimmed) && /\d$/.test(previous.text)) {
      previous.text = `${previous.text} ${trimmed}`;
      previous.raw = `${previous.raw}\n${raw}`;
      continue;
    }
    out.push({ text: normalizeFactText(raw), raw, line: i + 1 });
  }
  return out;
}

/** Заголовок: `# …`, строка с `:` на конце или короткая строка перед непустой. */
function detectSections(lines: readonly LogicalLine[]): EvidenceSection[] {
  const sections: EvidenceSection[] = [];
  for (let i = 0; i < lines.length; i++) {
    const title = lines[i]?.text ?? "";
    if (!title || title.length > 80) continue;
    const isHash = title.startsWith("#");
    const isColon = title.endsWith(":");
    const isShort =
      title.length <= 40 &&
      (i === 0 || lines[i - 1]?.text === "") &&
      i + 1 < lines.length &&
      lines[i + 1]?.text !== "";
    if (!isHash && !isColon && !isShort) continue;
    sections.push({
      anchor: `#s:${sections.length + 1}`,
      title: title.replace(/^#+\s*/, "").replace(/:$/, "").trim(),
      line: lines[i]?.line ?? i + 1,
    });
  }
  return sections;
}

/** Заголовок последней секции, предшествующей строке факта. */
function sectionTitleAt(sections: readonly EvidenceSection[], line: number): string {
  let title = "";
  for (const section of sections) {
    if (section.line > line) break;
    title = section.title;
  }
  return title;
}

/** Признак чужого товара, которого нет в заголовке основного товара. */
function foreignItemWord(text: string, mainTitle: string): boolean {
  const title = mainTitle.toLowerCase();
  for (const match of text.matchAll(OTHER_ITEM_RE)) {
    if (!title.includes(match[0].toLowerCase())) return true;
  }
  return false;
}

type FactKind = EvidenceFact["kind"];

/** Классификация числа по ближайшему контексту — мусор не становится ценой. */
function classify(
  candidate: string,
  before: string,
  after: string,
  currency: string | undefined,
  sectionTitle: string,
  mainTitle: string,
  lineText: string,
): FactKind {
  const near = `${before} ${after}`;
  if (PERCENT_AFTER_RE.test(after) || PERCENT_BEFORE_RE.test(before)) return "percent";
  if (REVIEW_RE.test(near)) return /[.,]/.test(candidate) ? "rating" : "other";
  if (OTHER_SECTION_RE.test(sectionTitle) || foreignItemWord(lineText, mainTitle)) return "other";
  return currency ? "price" : "other";
}

function extractFacts(lines: readonly LogicalLine[], sections: readonly EvidenceSection[]): EvidenceFact[] {
  const facts: EvidenceFact[] = [];
  // Один нормализованный поток со смещениями: окно контекста строится за O(len).
  const stream = lines.map((line) => line.text).join("\n");
  const offsets: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    offsets.push(cursor);
    cursor += line.text.length + 1; // разделитель "\n"
  }
  const mainTitle = sections[0]?.title ?? "";

  for (let i = 0; i < lines.length; i++) {
    if (facts.length >= MAX_FACTS) break;
    const logical = lines[i];
    if (!logical) continue;
    const dates = findDateSpans(logical.text);
    const rates = findRateSpans(logical.text);
    const sectionTitle = sectionTitleAt(sections, logical.line);
    for (const match of logical.text.matchAll(AMOUNT_RE)) {
      if (facts.length >= MAX_FACTS) break;
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (dates.some((s) => start >= s.start && end <= s.end)) continue;
      if (rates.some((s) => start >= s.start && end <= s.end)) continue;
      const candidate = match[0];
      if (isDateLike(candidate) || isRateLike(candidate)) continue;
      const parsed = parseAmount(candidate);
      if (!parsed.value) continue;
      const near = logical.text.slice(Math.max(0, start - 12), Math.min(logical.text.length, end + 12));
      const currency = parsed.currency ?? currencyOf(near);
      const before = logical.text.slice(Math.max(0, start - 24), start);
      const after = logical.text.slice(end, end + 24);
      const kind = classify(candidate, before, after, currency, sectionTitle, mainTitle, logical.text);
      // Голое число без валюты и без опознаваемого мусора — год/ID, не факт.
      if (kind === "other" && !currency && !REVIEW_RE.test(`${before} ${after}`)) continue;
      const lineOffset = offsets[i] ?? 0;
      const from = Math.max(0, lineOffset + start - CONTEXT_RADIUS);
      const to = Math.min(stream.length, lineOffset + end + CONTEXT_RADIUS);
      facts.push({
        anchor: `#e:${facts.length + 1}`,
        value: parsed.value,
        ...(currency ? { currency } : {}),
        raw: logical.raw.trim(),
        context: normalizeFactText(stream.slice(from, to)),
        line: logical.line,
        kind,
      });
    }
  }
  return facts;
}

/** Индекс страницы: детерминированный снимок секций и сумм. */
export function buildEvidenceIndex(url: string, text: string, hash: string): EvidenceIndex {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = logicalLines(normalized);
  const sections = detectSections(lines);
  const facts = extractFacts(lines, sections);
  return {
    handle: makeHandle(hash),
    url,
    hash,
    fetchedAt: new Date().toISOString(),
    sections,
    facts,
    totalLines: normalized.split("\n").length,
    totalFacts: facts.length,
  };
}
