# Persistent Goal с независимым верификатором (design)

**Дата:** 2026-12-07 · **Задача PFT:** `PZVO4Z` (H05) · **Статус:** принято
**Источник:** [harness borrow matrix](../development/2026-11-19-harness-borrow-matrix.md) §2 ·
[карта ответственности гейтов](../agents/gate-responsibility-map.md) · INV-22

## Проблема

У MMA есть состояние плана между пользовательскими ходами (`PlanStore`, `PlanSession`),
улики в `finalAudit`, единый путь гейтов `hallucination → critic → audit` и гвард INV-22.
Но нет **цели** (`/goal`), которая жила бы между ходами и принималась бы по улике,
а не по слову модели. H03 (2026-11-30) зафиксировал карту гейтов и гвард, но явно
отметил: «Persistent Goal не реализован». Триггер наступил, execution-слой готов.

## Решение (волны 0+1 в этой ветке)

**Goal — только поставщик улики.** Он не выносит вердикт, не меняет порядок гейтов
и не вводит новую фазу петли. Финальное слово остаётся за `AuditGate` (INV-22).

### Контракт

- Цель хранится рядом с планом, per-session: `src/modules/execution/goal-store.ts`
  (новый файл, ≤300 строк; не раздувать `plan-store.ts` 243 и `plan-session.ts` 262).
- `GoalVerifier.collectGoalEvidence()` (`src/modules/execution/goal-verifier.ts`) возвращает
  `{ passed, pending, degraded? }` — **улику**, не решение. Запрещены `.evaluate()`,
  `finalAnswerAccepted`, `stopReason =`, `success: true`, `kind:"break|continue|return"`
  (те же правила, что в сканере `tests/arch/helpers/single-verification-path.ts`).
- Улика подмешивается в `FinalAuditResult` через `pendingSteps`/`summary` —
  `loop-gates.ts` и `audit-gate.ts` не трогаются.
- Бюджет верификатора: переиспользуется `critic.maxTokens` (нового ключа конфига нет).
- Fail-open: сломанный/недоступный верификатор оставляет диагностику
  `goal_verifier_degraded` и не меняет результат прогона.

### Изменение публичного контракта

`goal_verifier_degraded` добавляется в закрытый union `DIAGNOSTIC_EVENTS`
(`src/output/types.ts`). Поскольку `SessionLogEntry.type` включает `DiagnosticEvent`,
это **изменение формата `session.jsonl`** (аддитивный тип записи). Обязательно:
- тест, где сигнал встречается (`tests/arch/observability-coverage.test.ts`);
- строка в `docs/agents/observability.md`.

Команда `/goal` и её i18n — **волна 2**: `group:"agent"`, `surfaces:["terminal","tui"]`,
без веба. Подкоманды `show|set|clear`; текст до `--` — цель, после — критерии
`file-exists:` / `substring-in-file:`. Свободный критерий остаётся pending.

### Шов в ядро

`AgentDeps.goalEvidence?: () => GoalEvidence` — опциональный, по образцу
`finalAudit`/`prepareFinalAudit`/`commitFinalAudit`. Вайринг в
`src/core/bootstrap/agent-phase.ts` и `session-runner-wiring.ts` (последний на 287 строк —
при переполнении вынести вайринг в отдельный файл). Модуль не импортирует
`core/agent/*` и не вызывает чужие `.handler(` (INV-3/4).

## Волны

| Волна | Содержание | Статус |
|---|---|---|
| 0 | Эта спека + ссылки в `docs/specs/README.md`, `docs/agents/observability.md`, снятие пометки в `gate-responsibility-map.md` | реализовано |
| 1 | `goal_verifier_degraded`, `goal-store.ts`, `goal-verifier.ts`, подмешивание улики в `final-audit.ts`, шов в `deps.ts`, вайринг, тесты | реализовано |
| 2 | Команда `/goal` в `commands/spec.ts` + хендлер в `repl-commands-agent.ts` + i18n en/ru | реализовано |
| 3 | Гейты и живой прогон: `tests/execution/goal-check.test.ts`, реальный `collectGoalEvidence` в сканере INV-22, `bun run quality` | реализовано |

## Критерии приёмки

- Цель не закрывается словом модели: поставщик улики проходит гвард INV-22, но не
  пишет вердикт.
- Fail-open оставляет `goal_verifier_degraded` в логе/диагностике и не роняет ход.
- Порядок `hallucination → critic → audit` и один путь финального вердикта не изменены.
- Регрессионный тест падает без правки.

## Вне скоупа

- Новый ключ конфига `goal.*` (бюджет переиспользует `critic.maxTokens`).
- Веб-поверхность `/goal` и REST/SSE-события.
- Изменение `loop-gates.ts`, `audit-gate.ts`, `critic-gate.ts` ради второго вердикта.
- `CHANGELOG.md` — только по явной команде (AGENTS.md §10).
