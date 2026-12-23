/** Детектор PII (РФ + РБ, regex + контрольные суммы + контекстный confidence). */
import type { Finding } from "../../types";
import { urlRanges } from "../../normalize";
import { detectRfPii } from "./rf";
import { detectByPii } from "./by";
import { detectNaturalPii } from "./natural";
import { detectAdPii } from "./ad";
import { detectIntlPii } from "./intl";

export { detectRfPii } from "./rf";
export { detectByPii } from "./by";
export { detectNaturalPii } from "./natural";
export { detectAdPii } from "./ad";
export { detectIntlPii } from "./intl";
export * from "./checksums";

/** Все находки класса `pii` (РФ, РБ, AD, международные). Исключаем только URL — e-mail это цель. */
export function detectPii(text: string, excluded = urlRanges(text)): Finding[] {
  return [
    ...detectRfPii(text, excluded),
    ...detectByPii(text, excluded),
    ...detectNaturalPii(text, excluded),
    ...detectAdPii(text, excluded),
    // Сетевые/крипто-формы ловим и внутри URL: адрес кошелька или внутренний IP
    // в ссылке — такая же утечка; path-детектор URL по-прежнему игнорирует.
    ...detectIntlPii(text, []),
  ];
}
