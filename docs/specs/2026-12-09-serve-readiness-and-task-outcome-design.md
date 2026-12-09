# Service readiness и исход задачи в `session.jsonl`

**Дата:** 2026-12-09 · **Ветка:** `fix/serve-ready-and-audit` · **Статус:** target — контракт до кода  
**Задача:** press-f-tasks `FJQGCB`  
**Связанные:** [Agent Service API](./2026-10-08-agent-service-api-design.md) · [service-api](../agents/service-api.md) ·
[observability](../agents/observability.md) · [gates](../agents/gates.md)

**Harness change.** Меняется два сервисных контракта: `/v1/ready` перестаёт «залипать» на
транзиентном отказе пробы, а `session.jsonl` получает терминальную запись `service_task` со
статусом задачи. REST/SSE-схемы и формат `JobObject` не меняются; старые читатели журнала
игнорируют новую семантическую запись, потому что поля `status`/`duration` уже существуют.
Откат: вернуть кэш отказа на 30 с и убрать вызов терминального лога.

## 1. Проблема

`telegram-digest` за четыре дня (27 задач, 18 успешных сводок) трижды получил
`GET /v1/ready → 503 provider not ready: unreachable`, хотя chat-задачи в те же минуты
выполнялись. Причины:

1. `preflightProvider` по умолчанию ждёт **3 с**; `opencode-go` на холодном запросе
   `max_tokens: 1` иногда отвечает дольше, особенно при коротком сетевом сбое.
2. Любой отказ readiness-пробы кэшируется на **30 с** (`READY_CACHE_MS`), поэтому
   следующий `GET /v1/ready` продолжает отдавать 503 уже после восстановления провайдера.
3. В `session.jsonl` пишется только **старт** задачи (`service_task` без статуса).
   При сбое/отмене/таймауте журнал не говорит, чем задача кончилась — статус приходится
   восстанавливать по `assistant`/SSE или не восстанавливать вовсе.

Цель: readiness отражает текущее состояние провайдера без ложных «залипаний», а журнал
даёт однозначный исход каждой задачи.

## 2. Non-goals

- Не меняются `POST /v1/sessions/:id/tasks`, статусы/коды `JobObject`, SSE-события
  `task.*`, webhook-контракт и OpenAPI-схемы.
- Не вводится config-ключ и не меняется формат `llm_request`/`service_task` старта.
- Не добавляется эвристика «недавно был успешный ход → ready»: readiness остаётся
  результатом явной пробы, только с честным таймаутом и кэшем.
- Не меняется pricing-контракт; отдельная запись `hy4-flash` в таблице цен — данные.

## 3. Контракт `/v1/ready`

| Правило | Формулировка |
| --- | --- |
| **INV-SR-1** | Readiness-проба использует таймаут `READY_PROBE_TIMEOUT_MS = 8000` мс (отдельно от 3 с по умолчанию у `preflightProvider`). |
| **INV-SR-2** | Кэшируется только **успешный** результат (`READY_CACHE_MS = 30 000`). Отказ не кэшируется: следующий запрос снова пробует провайдера. |
| **INV-SR-3** | Rate-limit и 429-семантика не меняются: бюджет 6 «холодных» проб в минуту. Ошибка пробы по-прежнему пишется `provider_degraded` в `app.jsonl` (INV-15). |

Следствие: `/v1/ready` не может «застрять» в 503 на 30 с после одного таймаута. При
недоступном провайдере 503 остаётся честным, но каждый следующий запрос перепроверяет
состояние (в рамках rate-limit).

## 4. Контракт терминального `service_task`

На каждый терминальный исход задачи пишется **ровно одна** запись
`type: "service_task"` (та же, что стартовая; новый тип события не вводится):

| Поле | Значение |
| --- | --- |
| `jobId` | id задачи |
| `status` | `succeeded` \| `failed` \| `cancelled` \| `timeout` |
| `duration` | мс от `startedAt` (fallback `createdAt`) до терминального перехода |
| `content` | `task <jobId> (<mode>) status=<status>` + для failed/timeout `error=<problem type>` |

Инварианты:

- **INV-SR-4.** Успех (`settleTask`), провал (`finishFailure`), таймаут (`finishFailure`
  с problem type `…/timeout`) и отмена (`cancelTask`) оставляют терминальную запись.
- **INV-SR-5.** Терминальная запись не дублируется: `settleTask` после отмены не пишет
  второй исход; `finishFailure` вызывается один раз.
- **INV-SR-6.** Стартовая запись `service_task` остаётся без `status`/`duration`;
  терминальность определяется наличием `status`.

Запись best-effort: сбой журнала не роняет ход (как у стартовой записи).

## 5. Pricing

В `src/modules/pricing/prices.ts` добавляется `hy4-flash`:
`input 0.07`, `output 0.281` USD за 1M токенов (OpenCode Go). `pricedInput` не задаётся,
поэтому cached-токены считаются по input-цене — консервативно, без выдуманной скидки.

## 6. Гейты

| Инвариант | Гейт |
| --- | --- |
| INV-SR-1/2 | `tests/service/ready-retry.test.ts` (fail→ok без ожидания 30 с), `tests/modules/providers/preflight-timeout.test.ts` |
| INV-SR-3 | `tests/service/ready-rate-limit.test.ts`, `tests/service/ready-opencode-provider.test.ts` |
| INV-SR-4/5/6 | `tests/service/task-outcome-log.test.ts` (success/failed/cancelled, ровно одна запись) |
| Pricing | `tests/pricing.test.ts` (`hy4-flash` resolve/calculate) |

## 7. Откат

Отдельные коммиты по волнам: readiness → журнал → цена. Откат каждой волны независим;
REST/SSE и старые session-логи читаются без изменений.
