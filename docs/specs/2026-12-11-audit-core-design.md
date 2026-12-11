# Аудит ядра (2026-12-11): patch-level фиксы компакции, директив, fingerprint и OTel

**Дата:** 2026-12-11 · **Статус:** реализовано · **Ветка:** `fix/audit-core` · **Задача:** `3P9K6Q`
**Источник:** аудит ядра 2026-12-11 (High/Medium/Low находки в задаче PFT).

**Что это.** Пакет точечных исправлений ядра без смены публичных контрактов. Спека
patch-level: фиксирует, что именно считается правильным поведением, чтобы тесты и
код не разъезжались. Публичный API (`src/core/api/`), формат `session.jsonl` и схема
конфига не меняются.

## 1. Компакция: hard-drop без пустого сокращения

`hardDropOldest` дропает `nonSystem.length - keep*2` старейших сообщений. При
`keep < len <= keep*2` голова (`head`) пуста: дропать нечего, но старый код всё
равно добавлял `[Compressed: 0 … hard-dropped …]`, инкрементил `compactionCount`
и мутировал историю. Это ложный прогресс и лишний штраф качества.

**Правило.** Если `nonSystem.length <= keep * 2` — возвращать `null`, не мутируя
состояние (ни `messages`, ни `compactionCount`, ни ledger/facts, ни `onCompact`).
Вызывающий (`compactAdaptive`) остаётся на предыдущем результате.

Гейт: `tests/core/manager-compaction-stages.test.ts` — при 0 фактически
выброшенных turns результат `null`, история/счётчик не изменились.

## 2. Директивы: supersede вместо дубля + сброс `repeated_call`

`issueDirective` добавлял сообщение при каждом вызове. Для `repeated_call`,
который выдаётся в нескольких итерациях подряд, это копило одинаковые
`<system-summary>` в истории.

**Правило.** Повторная выдача директивы с тем же `id` — это supersede: сначала
вычёркиваем прошлое сообщение (`supersedeDirective`, пока реестр хранит старый
текст), затем ставим новый текст через `setStandingDirective` и `addMessage`.
Итого в истории не больше одного сообщения на `id`.

Дополнительно: когда повторный вызов больше не наблюдается
(`detectRepeatedToolCall().repeated === false`), `loop-llm` снимает директиву
`repeated_call` через `clearDirective` — модель не должна продолжать читать
«ответь сейчас» после смены подхода.

Гейты: `tests/core/directives-supersede.test.ts` (повторная выдача не плодит
сообщения, текст обновляется), `tests/core/loop-llm-repeated-clear.test.ts`
(условие снялось — директива ушла).

## 3. Диагностика fail-open

Принцип INV-15: fail-open обязан оставить сигнал, иначе поломка неотличима от
штатной работы. Закрыты три места:

- `Playbook` — синглтон по пути создавался первым вызывающим; поздний
  `getPlaybook(path, onDiagnostic)` больше не терял канал. Добавлен
  `Playbook.setDiagnostic`, `getPlaybook` обновляет приёмник у существующего
  экземпляра.
- `seedRunnerHistory` — при ошибке `getHistory` пустой контекст больше не
  молчит: пишется `logger.warn` с причиной.
- `summarizeOldTurns` — `null` из-за ошибки провайдера или пустого ответа
  сообщается через `onDiagnostic`; `loop-setup` транслирует это в
  `deps.onDiagnostic` (`operation: "compaction.llm_summary"`).

Гейты: `tests/core/playbook-diagnostic.test.ts`,
`tests/core/session-runner-history-diagnostic.test.ts`,
`tests/core/compaction-llm-summary.test.ts` (расширение).

## 4. Fingerprint после ленивых блоков (B16/B17)

`ensureSessionStart` снимал `fingerprint` из `buildSystemPrompt()` ДО
`ensureLazyBlocks`, хотя ленивые блоки входят в сборку и бюджет. В результате
отпечаток не совпадал на следующем ходе и резолв переполнения выполнялся каждый
раз.

**Правило.** `overflowFingerprint` вычисляется после `ensureLazyBlocks` (до или
после резолва — резолв-замены на отпечаток не влияют). Тогда второй ход с теми же
входами дешёво пропускается.

Гейт: `tests/core/session-start-resume.test.ts` — второй вызов
`ensureSessionStart` не переразрешает, когда fingerprint стабилен.

## 5. OTel span закрывается и на throw

`executeAgentLoop` завершал `agent.run` span только по успешным возвратам.
Исключение внутри цикла оставляло span незакрытым (потерянная телеметрия).

**Правило.** Тело цикла обёрнуто в `try/catch/finally`-эквивалент: успех —
`ended("ok")`, throw — `ended("error", { error.type, error.message })`, после чего
ошибка пробрасывается дальше. Двойного закрытия нет (`spanClosed`).

Гейт: `tests/core/loop-run-otel-span.test.ts` — throw внутри цикла экспортирует
span со статусом `error`.

## 6. Low

- `loop-final.ts` — «бюджет» одного деградированного повтора вынесен в константу
  `CRITIC_DEGRADED_RETRY_LIMIT` вместо литерала `1`.
- `prompt-overflow.ts` — английские подсказки (`run "mma context …"`,
  `edit "…"`, `increase contextWindow …`) переведены на `t()`; ключи
  `prompt.overflow.hint_cmd|hint_entry|hint_increase_window` в `en.json`/`ru.json`.
- Убраны дублирующиеся JSDoc в `prompt-info.ts` и `prompt-phase.ts`.
- `manager-quality.ts` — нулевой бюджет истории больше не даёт фиктивную
  `load=0`: пустая история — `1`, непустая — `0` (нет знаменателя). Остальные
  факторы не менялись.

Гейты: `tests/core/prompt-overflow-i18n.test.ts`,
`tests/core/manager-quality.test.ts`; дубли JSDoc держит
`docs-consistency`/ручное ревью (отдельного гейта нет — Low).

## 7. Вне объёма

- `src/tools`, `src/modules`, `src/llm`, `CHANGELOG.md` не трогаются.
- Публичные контракты не менялись; новые ключи конфига не вводятся.
