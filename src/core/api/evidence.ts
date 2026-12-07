/**
 * Публичный порт evidence (спека 2026-12-07-evidence-handle, §2).
 *
 * Ядро и гейты работают с фактами по непрозрачному хендлу, а не с путями к
 * сохранённым страницам. Реализация живёт в `src/modules/evidence/api.ts`;
 * сюда импортируют только типы, чтобы не тянуть модуль в ядро (INV-3).
 */

/** Один проиндексированный факт: сумма с якорем и исходным фрагментом. */
export interface EvidenceFact {
  /** `#e:n` — позиционный якорь факта, стабильный для одного hash. */
  anchor: string;
  /** Каноническое число, например `749.99`. */
  value: string;
  /** BYN | RUB | USD | EUR. */
  currency?: string;
  /** Исходный фрагмент, включая разорванный переносом номер. Не нормализуется. */
  raw: string;
  /**
   * Нормализованное окно текста вокруг факта (±150 символов до и после).
   * Несёт имя продавца/товара рядом с ценой, чтобы не перечитывать страницу.
   */
  context: string;
  /** 1-based номер строки исходного текста. */
  line: number;
  /**
   * `price` — цена с маркером валюты; `rating` — рейтинг; `percent` — процент;
   * `other` — число из отзывов, аксессуара или другого товара. Query по умолчанию
   * возвращает только `price`.
   */
  kind: "price" | "rating" | "percent" | "other";
}

/** Секция страницы: заголовок с позиционным якорем. */
export interface EvidenceSection {
  /** `#s:n` — позиционный якорь секции. */
  anchor: string;
  title: string;
  line: number;
}

/** Индекс одной прочитанной страницы. */
export interface EvidenceIndex {
  /** `ev:web:<hash>` — непрозрачный адрес внутри сессии. */
  handle: string;
  url: string;
  /** Хеш, переданный источником в `ingest`. */
  hash: string;
  /** ISO-время индексации. */
  fetchedAt: string;
  sections: EvidenceSection[];
  facts: EvidenceFact[];
  totalLines: number;
  totalFacts: number;
}

/** Единственный контракт между ядром/гейтами и модулем evidence. */
export interface EvidencePort {
  ingest(url: string, text: string, hash: string, sessionId: string): EvidenceIndex;
  /** Чужой handle из другой сессии отвергается — `null`. */
  resolve(handle: string, sessionId: string): EvidenceIndex | null;
  /** Детерминированный ранкинг; по умолчанию topK = 10, только `kind: "price"`. */
  query(handle: string, sessionId: string, question: string, topK?: number): EvidenceFact[];
}
