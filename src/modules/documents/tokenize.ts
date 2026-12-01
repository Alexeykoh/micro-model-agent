/**
 * Токенизация и лёгкий стемминг для поиска по документам (INV-D4).
 *
 * Без зависимостей: Unicode-слова, стоп-слова RU/EN и отсечение частых
 * окончаний. Стеммер намеренно консервативный (минимум 3 символа в основе):
 * он сводит «договоры»/«договор», «цены»/«цена», «containers»/«container», но
 * не пытается быть полным морфологическим анализатором.
 */

const WORD_RE = /[\p{L}\p{N}]+/gu;

/** Служебные слова, не несущие поисковой ценности (RU/EN). */
const STOP_WORDS = new Set([
  "и", "в", "во", "на", "с", "со", "по", "для", "из", "от", "до", "к", "ко", "о", "об", "обо",
  "не", "ни", "но", "или", "а", "же", "ли", "бы", "что", "как", "это", "этот", "эта", "эти",
  "тот", "та", "те", "все", "весь", "вся", "его", "ее", "их", "он", "она", "оно", "они",
  "мы", "вы", "я", "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are",
  "was", "were", "be", "been", "by", "with", "as", "at", "from", "this", "that", "these",
  "those", "it", "its",
]);

/** Частые окончания, от длинных к коротким. */
const SUFFIXES = [
  "иями", "ями", "ами", "ыми", "ими", "ment", "ing", "ed", "es", "ly", "ов", "ев", "ий", "ый",
  "ая", "ое", "ые", "ых", "их", "ей", "ой", "ам", "ям", "ах", "ях", "ом", "ем", "s", "у", "ю",
  "а", "я", "ы", "и", "е", "о", "ь",
].sort((a, b) => b.length - a.length);

/** Минимальная длина основы: короче — не режем (иначе склеиваются разные слова). */
const MIN_STEM = 3;

/** Слова текста в нижнем регистре без стоп-слов. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const match of text.toLowerCase().matchAll(WORD_RE)) {
    const word = match[0];
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    out.push(word);
  }
  return out;
}

/** Отсекает одно частое окончание, если основа остаётся достаточно длинной. */
export function stem(word: string): string {
  for (const suffix of SUFFIXES) {
    if (word.length - suffix.length >= MIN_STEM && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/** Стемы текста с повторами (для TF). */
export function textStems(text: string): string[] {
  return tokenize(text).map(stem);
}

/** Уникальные стемы запроса (без стоп-слов). */
export function queryStems(query: string): string[] {
  return [...new Set(tokenize(query).map(stem))];
}
