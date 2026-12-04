/**
 * Поиск по чанкам корпуса (INV-D4): токенизация + стемминг, BM25 с IDF и
 * нормализацией длины. Секция даёт дополнительный вес, имя файла — только
 * небольшой tie-break (расширение не превращает документ в совпадение).
 * Честная пустая выдача — не ошибка.
 */
import type { DocEntry } from "./corpus";
import type { DocChunk } from "./chunks";
import { queryStems, stem, textStems } from "./tokenize";

/** Максимум попаданий в выдаче `document_find` (INV-D4). */
export const FIND_LIMIT = 20;

/** Потолок символов сниппета одного попадания (INV-D4). */
export const SNIPPET_CHARS = 240;

/** Параметры BM25 (стандартные значения по умолчанию). */
const K1 = 1.2;
const B = 0.75;
/** Вес совпадений в заголовке секции относительно текста. */
const SECTION_WEIGHT = 0.5;
/** Небольшой бонус за терм в пути — только чтобы развести равные по тексту. */
const PATH_BONUS = 0.05;

/** Одно попадание поиска: путь, секция, страница, сниппет и счёт. */
export interface SearchHit {
  rel: string;
  section?: string;
  page?: number;
  snippet: string;
  score: number;
}

/** Сниппет вокруг первого совпадения (по подстроке или по стему токена). */
function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  let pos = -1;
  for (const term of terms) {
    const i = lower.indexOf(term);
    if (i >= 0 && (pos === -1 || i < pos)) pos = i;
  }
  if (pos < 0) {
    // Стемминг: «договоры» ищет «договор», подстроки нет — ищем по токенам.
    for (const match of lower.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (terms.includes(stem(match[0]))) {
        pos = match.index ?? 0;
        break;
      }
    }
  }
  const start = pos > 40 ? pos - 40 : 0;
  const raw = text.slice(start, start + SNIPPET_CHARS).replace(/\s+/g, " ").trim();
  return raw.length > SNIPPET_CHARS ? raw.slice(0, SNIPPET_CHARS) : raw;
}

/** TF только по термам запроса. */
function termFrequencies(stems: string[], terms: Set<string>): Map<string, number> {
  const tf = new Map<string, number>();
  for (const term of stems) if (terms.has(term)) tf.set(term, (tf.get(term) ?? 0) + 1);
  return tf;
}

/** Кандидат первого прохода: чанк, его TF/длина и TF/длина секции. */
interface Candidate {
  entry: DocEntry;
  chunk: DocChunk;
  tf: Map<string, number>;
  len: number;
  secTf: Map<string, number>;
  secLen: number;
}

/** BM25-вклад поля: sum idf * tf*(k1+1) / (tf + k1*(1-b+b*len/avg)). */
function bm25(tf: Map<string, number>, len: number, avg: number, idf: Map<string, number>): number {
  if (len === 0 || avg === 0) return 0;
  let score = 0;
  for (const [term, f] of tf) {
    const weight = idf.get(term) ?? 0;
    score += (weight * f * (K1 + 1)) / (f + K1 * (1 - B + (B * len) / avg));
  }
  return score;
}

/** Порядок попаданий: счёт вниз, затем путь/секция/сниппет вверх (стабильно). */
function compareHits(a: SearchHit, b: SearchHit): number {
  return (
    b.score - a.score ||
    a.rel.localeCompare(b.rel) ||
    (a.section ?? "").localeCompare(b.section ?? "") ||
    a.snippet.localeCompare(b.snippet)
  );
}

/**
 * Ищет чанки по запросу: стемминг, BM25, вес секции и tie-break по пути.
 * Возвращает top-`limit` попаданий (score > 0), отсортированных по счёту.
 */
export function searchChunks(entries: DocEntry[], query: string, limit = FIND_LIMIT): SearchHit[] {
  const terms = queryStems(query);
  const cap = Math.max(0, limit);
  if (terms.length === 0 || cap === 0) return [];

  const termSet = new Set(terms);
  const candidates: Candidate[] = [];
  const df = new Map<string, number>();
  let totalLen = 0;
  let chunks = 0;

  for (const entry of entries) {
    for (const chunk of entry.chunks) {
      const stems = textStems(chunk.text);
      if (stems.length === 0) continue;
      const tf = termFrequencies(stems, termSet);
      if (tf.size === 0) continue;
      const secStems = chunk.section ? textStems(chunk.section) : [];
      candidates.push({
        entry,
        chunk,
        tf,
        len: stems.length,
        secTf: termFrequencies(secStems, termSet),
        secLen: secStems.length,
      });
      chunks += 1;
      totalLen += stems.length;
      for (const term of tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  if (chunks === 0) return [];

  const avgLen = totalLen / chunks;
  const avgSecLen = candidates.reduce((n, c) => n + c.secLen, 0) / chunks;
  const idf = new Map<string, number>();
  for (const term of terms) {
    const n = df.get(term) ?? 0;
    idf.set(term, Math.log(1 + (chunks - n + 0.5) / (n + 0.5)));
  }
  const relStems = new Map<string, Set<string>>();

  const hits: SearchHit[] = [];
  for (const candidate of candidates) {
    let score = bm25(candidate.tf, candidate.len, avgLen, idf);
    if (candidate.secLen > 0) {
      score += SECTION_WEIGHT * bm25(candidate.secTf, candidate.secLen, avgSecLen, idf);
    }
    if (score <= 0) continue;
    let rel = relStems.get(candidate.entry.rel);
    if (!rel) {
      rel = new Set(textStems(candidate.entry.rel));
      relStems.set(candidate.entry.rel, rel);
    }
    for (const term of terms) if (rel.has(term)) score += PATH_BONUS;
    hits.push({
      rel: candidate.entry.rel,
      section: candidate.chunk.section,
      ...(candidate.chunk.page !== undefined ? { page: candidate.chunk.page } : {}),
      snippet: snippetOf(candidate.chunk.text, terms),
      score,
    });
  }

  hits.sort(compareHits);
  return hits.slice(0, cap);
}
