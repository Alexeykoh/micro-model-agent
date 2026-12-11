# Аудит-гигиена гейтов: i18n, DEBT, TODO, e2e

**Дата:** 2026-12-11 · **Ветка:** `fix/audit-gates` (от `dev`) · **Статус:** контракт до кода
**Задача:** `JG4DQ3` · **Опора:** [gates](../agents/gates.md), [debt](../agents/debt.md),
[code-style](../agents/code-style.md), [style-rules](./../../tests/arch/style-rules.test.ts)

## 1. Проблема

Аудит 2026-12-11 нашёл семь мест, где гейт либо вакуумный, либо документация не
совпадает с конфигом:

1. [style-rules](../../tests/arch/style-rules.test.ts) объявляет раздел «Пользовательские
   строки» под гвардом `tests/i18n.test.ts` (якорь `ru`), но тот тест проверяет только
   симметрию ключей `en`/`ru`. Код может вообще не вызывать `t()`, и гейт этого не заметит.
2. [debt-register](../../tests/arch/debt-register.test.ts) сканирует `src` и `docs`, но не
   `tests`; три `DEBT(...)`-пометки в тестах выпали из проверки и осиротели.
3. Три `TODO` в `src/` живут без трекинга: `cli/main-oneshot.ts`, `config/types.ts`,
   `runtime/file-search.ts` (плюс ссылка на план в assets).
4. [browser-session](../../tests/browser-session.test.ts) держит `it.skip` на единственном
   живом open-сценарии: тест не исполняется даже там, где Chromium установлен.
5. `gates.md` и `AGENTS.md` говорят, что `tests/e2e/**` вне `bun test`, но `bunfig.toml`
   исключает только `tests/integration/**`; на деле e2e спасает лишь имя файла
   (`*.e2e-test.ts`, не `*.test.ts`), то есть конвенция, а не конфиг.
6. [debt.md](../agents/debt.md) ссылается на «Правило 9», хотя долг — §8 `AGENTS.md`.
7. CI (`quality.yml`) запускает `check:arch` только внутри полного `bun test`; отдельного
   шага «архитектурные гейты» нет, падение тонет в общем прогоне.

**Не-цели:** не менять формат `session.jsonl`, конфиг-схему, API модулей и `CHANGELOG.md`;
не увеличивать baseline `as any`; не включать Playwright/e2e в штатный прогон.

## 2. i18n-гарант: скан стоков вывода

Гейт в `tests/arch/style-rules.test.ts` получает три экспорта:

- `USER_VISIBLE_SINK_RES` — регулярки на **сток** пользовательского текста, а не на
  произвольные строки:
  - `writeLine("…")`, `printAbove("…")`, `writeNonTtyLine("…")`;
  - те же стоки через `pc.<color>("…")`;
  - в `assets/**/*.ts` — `.textContent|innerHTML|innerText|placeholder|title = "…"` (и
    template-вариант).
- `I18N_LITERAL_ALLOWLIST` — `файл + литерал` → причина. Разрешены нетекстовые
  литералы (пунктуация, глифы, примеры) и бренд-строка `micro-models-agent ${version}`.
- `findI18nViolations(files)` — чистая функция: возвращает нарушения. В кандидаты
  попадает только «проза» (≥2 слов из букв длиной ≥2), чтобы не ловить `""`, `"─"`,
  `"a, b, c"` и имена полей.

Эвристика сознательно узкая: она ловит новый литерал в известном стоке, но не
доказывает отсутствие обхода (например, литерал, собранный в переменной). Это
записано и в комментарии теста, и в таблице гейтов. Позитивный контроль —
`findI18nViolations` на синтетическом фикстуре с нарушением.

## 3. DEBT: сканируются и тесты

`SCAN_ROOTS` расширяется до `["src", "docs", "tests"]`. Сам тест-гвард
(`tests/arch/debt-register.test.ts`) исключается из скана: он содержит синтетические
пометки как фикстуры сканера. Три осиротевшие пометки устраняются:

- `plan-nudge-counts-readonly-bash` — работа оплачена (`bash-mutation.ts` + тест);
  пометка в тесте заменяется ссылкой на инцидент без `DEBT()`, запись добавляется в
  раздел «Оплачено».
- `turn-browser-gate`, `hosted-reasoning-discovery` — уже оплачены; в тестах остаётся
  историческая формулировка без `DEBT()`-токена.

## 4. TODO: гейт трекинга

Новый `tests/arch/todo-tracking.test.ts` сканирует `src/**/*.ts|tsx` на
`\b(TODO|FIXME|XXX)\b`. Строка допустима, только если рядом стоит `DEBT(<id>)` с живой
записью, либо её файл в allowlist с причиной (текст онбординга, где «TODO:» — часть
инструкции модели). Устаревшие ссылки на план (`TODO §1.6`, `TODO §1.13`) переписаны
без маркера; настоящий отложенный дефект `main-oneshot` становится
`DEBT(oneshot-context-probe-warning)`.

## 5. Браузерный skip и e2e-конфиг

- `tests/browser-session.test.ts`: `it.skip` → `it.skipIf(!hasChromium)`, где
  `hasChromium` — синхронная проверка `chromium.executablePath()` через `createRequire`
  (как в `tests/browser-bridge.test.ts`). Запись в `SKIP_MANIFEST` остаётся валидной:
  гейт видит `skipIf` как `conditional-skip` с тем же заголовком.
- `bunfig.toml` явно исключает `tests/e2e/**`; `gates.md` и `AGENTS.md` описывают
  оба каталога как исключённые и проверяемые отдельными конфигами.
- `debt.md` ссылается на §8, а `quality.yml` получает отдельный шаг
  `bun run check:arch` (архитектурные гейты не тонут в полном `bun test`).

## 6. Проверка

- `bun test tests/arch tests/output tests/docs-*` — зелёный.
- `bun test tests/arch/style-rules.test.ts tests/arch/debt-register.test.ts
  tests/arch/todo-tracking.test.ts` — включая позитивные контроли.
- `bun test tests/browser-session.test.ts` — open-тест исполняется при наличии Chromium
  и объявленно пропускается без него.
- `bun run quality` — зелёный; baseline `as any` не меняется.
