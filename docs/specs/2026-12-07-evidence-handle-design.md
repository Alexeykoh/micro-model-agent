# Evidence Handle: факты по непрозрачному хендлу

**Дата:** 2026-12-07 · **Статус:** target (волна 1 — инфраструктура) · **Ветка:** `feat/evidence-handle`
**Смежные контракты:** [architecture v2](./2026-10-12-architecture-v2-design.md) (INV-3/4/5/7/13),
[critic evidence provenance](./2026-11-03-critic-evidence-provenance-design.md).

## 1. Проблема

Гейты (hallucination, critic) и тулы сейчас работают с **путями к сохранённым страницам**
(`tmp/web-pages/<session>/<hash>.txt`) и с сырым текстом. Это три дефекта сразу:

1. Путь — не факт: он утекает в промпт/лог, его можно подменить, он привязан к ФС, а не к
   прочитанному документу.
2. Один и тот же текст нормализуется по-разному в `web-claims.ts` и `critic/web-evidence.ts`:
   `749\n,99 ƃ` на странице и `749,99` в ответе не сходятся.
3. Нет адресуемой единицы доказательства: критику и модели приходится перечитывать всю
   страницу, чтобы сослаться на цену.

Цель — заменить путь и сырой текст **непрозрачным хендлом**, по которому гейт запрашивает
уже проиндексированные факты с якорями.

## 2. Публичный контракт (порт ядра)

`src/core/api/evidence.ts` — единственный тип, через который модуль и ядро говорят об evidence:

```ts
interface EvidenceFact {
  anchor: string;        // #e:n
  value: string;         // каноническое число: "749.99"
  currency?: string;     // BYN | RUB | USD | EUR
  raw: string;           // исходный фрагмент, включая разорванный перенос (не нормализуется)
  context: string;       // нормализованное окно ±150 символов вокруг факта (имя продавца рядом с ценой)
  line: number;          // 1-based номер строки исходного текста
  kind: "price" | "rating" | "percent" | "other";
}

interface EvidenceSection {
  anchor: string;        // #s:n
  title: string;
  line: number;
}

interface EvidenceIndex {
  handle: string;        // ev:web:<hash>
  url: string;
  hash: string;          // хеш, переданный ingest (источник хендла)
  fetchedAt: string;     // ISO
  sections: EvidenceSection[];
  facts: EvidenceFact[];
  totalLines: number;
  totalFacts: number;
}

interface EvidencePort {
  ingest(url: string, text: string, hash: string, sessionId: string): EvidenceIndex;
  resolve(handle: string, sessionId: string): EvidenceIndex | null;
  query(handle: string, sessionId: string, question: string, topK?: number): EvidenceFact[];
}
```

Порт экспортируется из `src/core/api/index.ts`. Модуль реализует порт в
`src/modules/evidence/api.ts`; ядро и гейты не знают о модуле напрямую (INV-3).

### 2.1 Хендл

`handle = ev:web:<hash>`, где `<hash>` — санитизированная hex-строка переданного в `ingest`
хеша: из входной строки остаются только `[0-9a-f]`, усечённые до 32 символов; если
значимых символов меньше 8, берётся `sha256(hash)` (16 hex). Свойства:

- **Непрозрачность:** в хендле нет `/`, `..`, `.txt` и других путей. Хендл нельзя
  интерпретировать как файл или URL.
- **Детерминизм:** один и тот же `hash` даёт один и тот же хендл. Изменение текста меняет
  хеш на стороне источника, значит, меняется и хендл — stale-индекс не подменяет свежий.
- **Изоляция сессии:** хендл хранится в per-session хранилище; `resolve(handle, sessionId)`
  из другой сессии возвращает `null`. Хендл — не авторизация, а адрес внутри сессии.

### 2.2 Якоря и покрытие

- `#s:n` — секции по заголовкам (`# …`, строка с `:` на конце, короткая строка перед
  непустой), `n` — 1-based позиция в порядке появления.
- `#e:n` — факты, `n` — 1-based позиция в порядке появления. Якоря **позиционные** и
  стабильны для одного hash: повторная индексация того же текста даёт те же якоря.
- Покрытие индекса: `sections`, `facts`, `totalLines`, `totalFacts`. Индекс **не** хранит
  полные байты страницы, не исполняет JS и не индексирует даты/курсы как цены.
- Кап: 500 фактов на страницу, 200 индексов в store, TTL 30 минут с ленивым GC (без
  таймеров — INV-8).

### 2.3 Запрос

`query(handle, sessionId, question, topK = 10)` — детерминированный ранкинг по:

1. совпадению валюты вопроса и факта;
2. совпадению чисел вопроса и канонического `value`;
3. словам вопроса, найденным в заголовке секции факта;
4. словам вопроса в `raw` и в `context` (окно с именем продавца);
5. ценовым словам (`цена`, `цены`, `стоимость`, `price`, `сколько`, `стоит`).

**По умолчанию возвращаются только `kind === "price"`.** Рейтинги (`3,9 34 отзыва`),
проценты (`–7%`), счётчики отзывов и цены аксессуаров/других товаров остаются в индексе
с соответствующим `kind`, но не попадают в ответ модели — иначе агент проверяет каждый
факт и уходит в рендеренную страницу. Результат отсортирован по убыванию счёта, затем по
якорю (стабильность), обрезан до `topK` и до капа вывода (~2500 симв. в туле). Пустой/
неизвестный хендл даёт `[]` (fail-open, INV-12).

### 2.4 `next: evidence_query(handle, вопрос)`

Волна 2 добавляет тул `evidence_query` с аргументами `handle` и `question` (опционально
`topK`). Тул — тонкая обёртка над `EvidencePort.query`: никакой работы с путями, никакого
чтения ФС, никакого обхода allowlist. Модель видит только хендл и якоря; путь к странице
не попадает ни в аргументы, ни в вывод. Волна 1 тул **не** регистрирует.

Worked example для модели: вопрос «продавцы и цены» отвечается одним
`evidence_query(handle, "продавцы и цены")` — в выводе каждый факт печатает
`anchor`, `value`, `currency`, `raw`, `context`, `line`. `context` несёт имя продавца
рядом с ценой, поэтому `browser`, `curl` и `mcp__playwright__browser_evaluate` для
дословных фрагментов не нужны.

## 3. Единый нормализатор

`src/core/api/evidence-normalize.ts` — один источник правды для всех трёх потребителей
(`web-claims`, `critic/web-evidence`, индекс evidence):

- `normalizeFactText` — NFKC → удаление `Cf` → `\s+` → один пробел → trim. NBSP и
  narrow-NBSP сворачиваются в обычный пробел.
- `parseAmount(raw)` — `{ value, currency?, raw }`. Разделители разрядов убираются,
  десятичный разделитель канонизируется в `.`. `749\n,99 ƃ` → `value: "749.99"`,
  `currency: "BYN"`, `raw` сохранён дословно. `749.99` на странице и `749,99` в ответе
  дают одно и то же `value`.
- `isDateLike` / `findDateSpans` — даты (`6.12.2026`, `12.2026`, `2026-12-06`) не цены.
- `isRateLike` / `findRateSpans` — курсы (`0,036509`, `1,2345`, `0,036509,123`) не цены.
- `stripAmountSeparators` — глобальная нормализация текста для corpus-сверки (прежний
  `normalizeDigits`).
- `amountWindow` — окно вокруг суммы для выдержки критика (прежний `claimWindow`).

Локальные `normalizeDigits` и `claimWindow` остаются реэкспорт-обёртками над общими
функциями: поведение существующих тестов не меняется.

## 4. Волны внедрения

| Волна | Содержание | Гейт |
| ----- | ---------- | ---- |
| **W1 (эта)** | Порт и типы, нормализатор, store/index/query, ModuleDef, перевод двух потребителей на общий нормализатор | `tests/core/evidence-normalize.test.ts`, `tests/modules/evidence-*.test.ts`, существующие `hallucination-web-claim`/`critic-evidence` |
| W2 | Тул `evidence_query`, подключение хендла к web_fetch/saved-page, замена путей в гейтах | тесты тула и гейтов, `tests/tools/security-decl.test.ts` |
| W3 | Промпт: якоря вместо путей, бюджет выдержек, STYLE.md-совместимый вывод | `tests/core/system-prompt-*`, живой прогон |
| W4 | Телеметрия: `evidence.ingest/query` в `session.jsonl` с `source: module:evidence` | `tests/arch/fail-open-logged.test.ts`, observability |

## 5. Инварианты и гейты

- **INV-EH-1.** Хендл непрозрачен: ни путь, ни `..`, ни расширение файла. Гейт —
  `tests/modules/evidence-store.test.ts`.
- **INV-EH-2.** Хендл из другой сессии не резолвится. Там же.
- **INV-EH-3.** Якоря позиционные и стабильны для одного hash. Гейт —
  `tests/modules/evidence-index.test.ts`.
- **INV-EH-4.** Даты и курсы не попадают в `facts` как цены. Гейты —
  `tests/core/evidence-normalize.test.ts`, `tests/modules/evidence-index.test.ts`.
- **INV-EH-5.** Модуль говорит с ядром только через `src/core/api/` (INV-3/4), не критичен
  (INV-5), очищает store в `teardown` (INV-7). Гейты —
  `tests/arch/module-boundaries.test.ts`, `bun run typecheck`.
- **INV-EH-6.** Один нормализатор: `web-claims` и `critic/web-evidence` не держат локальных
  копий правил. Гейт — существующие `tests/hallucination-web-claim.test.ts`,
  `tests/critic-evidence.test.ts` + ревью импортов.
- **INV-EH-7.** Факт несёт контекст, мусор не выдаётся за цену: `context` — нормализованное
  окно ±150 символов, `raw` не меняется; рейтинг/процент/отзывы/чужие товары получают
  не-`price` `kind` и не возвращаются `query`. Гейты — `tests/modules/evidence-index.test.ts`,
  `tests/modules/evidence-query.test.ts`, `tests/tools/evidence-query.test.ts`.

## 6. Риски и не-цели

- Индекс — детерминированный офлайн-слой без LLM; он не «понимает» страницу, а только
  структурирует суммы и заголовки. Ложные цены возможны, но даты/курсы отсекаются.
- Волна 1 не меняет формат `session.jsonl`, не добавляет тул и не трогает i18n/CHANGELOG.
- Старые пути `fullPath` продолжают работать до волны 2: миграция не ломает критик.
