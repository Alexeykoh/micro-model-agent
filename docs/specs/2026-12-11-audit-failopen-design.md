# Fail-open аудит 2026-12-11: тихие catch → диагностика (patch-level)

> Задача: `B3JS65`. Инвариант: INV-15 ([architecture v2](./2026-10-12-architecture-v2-design.md) §1.4) —
> отказ подсистемы не должен выглядеть как её штатное отсутствие. Формат диагностики —
> [observability.md](../agents/observability.md).

## Что правильно

Fail-open path остаётся fail-open: ход/доставка/индекс не блокируются сверх необходимого.
Но каждый бывший молчащий `catch` обязан либо **не создавать мнимый успех**, либо оставить
проверяемый сигнал с `source`, `operation`, `kind`, `cause`.

Новый модуль ядра не вводится. Общий хелпер — `src/logger/diagnose.ts`
(`diagnose()` строит `Diagnostic`, `logDegraded()` пишет его через `logSilent` в `app.jsonl`).
Сайты, у которых уже есть `onDiagnostic`/`logSilent`, используют его напрямую.

## Решения по сайтам

| Сайт | Было | Стало |
| --- | --- | --- |
| `service/runtime/webhook.ts` (`applyEgress`) | ошибка DLP-проекции → отправляется сырой payload | **не доставлять**: `{ok:false, attempts:0, blocked:true}` + `delivery_degraded` (`service.webhook.dlp_projection`, `kind:"blocked"`). Не-JSON тело при включённом egress — тоже блок: редакцию нельзя подтвердить |
| `mcp/module.ts` (`callTool` handler) | `result.isError` / `result.error` → `success:true` | `success:false` + текст ошибки; форма ответа вынесена в `mcp/tool-result.ts` |
| `plugins/scheduler/lock.ts` | любой throw → `null` («занято») | busy (`ELOCKED`) → `info`; прочие ошибки (`EACCES`/`ENOENT`/…) → `warn` с кодом и причиной |
| `indexer/watch.ts`, `indexer/module.ts` | `.catch(() => {})` (пересборка, старт) | `logger.warn` с причиной; вотчер по-прежнему best-effort |
| `documents/cache.ts`, `indexer/cache.ts` | битый кэш = «файла нет» | `loadWithStatus()` возвращает `ok | absent | invalid(cause)`; `load()` сохраняет прежний контракт (`null`), но `invalid` логируется |
| `session/checkpoint-io.ts` | битый чекпоинт = «нет чекпоинта» | `loadCheckpointWithStatus()` → `SessionRead<TurnCheckpoint>` (`ok | missing | unreadable`); прежний `loadCheckpoint` — обёртка |
| `webui/chat/actions-api.ts` (index) | пустой `.catch` | `logSilent("warn", …, {operation:"webui.index.refresh"})` |
| `webui/session/run-agent.ts` (live usage) | пустой `catch` | `logger.logSilent("warn", …, {operation:"webui.live_usage"})`; ход не падает |
| `webui/state-sse.ts` (write) | пустой `catch` | `logger.logSilent("warn", …, {operation:"webui.sse.write"})`; клиент удаляется |
| `webui/session/request-forward.ts` (persist) | пустой `catch` | `logger.logSilent("warn", …, {operation:"webui.llm_request.persist"})` |
| `llm/openai-sse.ts` (битая строка) | пустой `catch` | `debug("LLM stream line skipped", {reason})` (штатный `SseDebug`) |
| `llm/provider-context.ts`, `llm/native-context.ts` | сетевой/парсинг отказ → `null` без следа | опциональный `ProbeLog` прокидывается по цепочке; отказ пишется с URL/причиной |
| `modules/providers/preflight.ts` (тело ошибки) | пустой `catch` при чтении текста 4xx/5xx | `log?.("Provider error body unreadable: …")` |

## Контракты

- `WebhookDeliveryResult.blocked` уже существовал (SSRF); теперь он же означает «DLP-проекция
  не удалась». `onDiagnostic` получает `Diagnostic` (не строку).
- `SseTransport` получает **опциональный** `logger?: Pick<Logger,"logSilent">`; объекты без него
  продолжают работать (тесты, сторонние вызывающие).
- `LockOptions` получает опциональный `log?: Pick<SchedulerLog,"diagnostic">`.
- `DocumentsCacheOptions`/`IndexCacheOptions` получают опциональный `logger?`.
- `loadCheckpointWithStatus` — аддитивный API; `loadCheckpoint` не меняется.
- `probeProviderContext`/`probeNativeCapabilities`/`probeChat` получают опциональный лог-колбэк
  последним аргументом/полем; отсутствие лога не меняет поведение.

## Проверки

- `tests/service/webhook-dlp-blocked.test.ts` — `filterClient` throws → fetch не вызван,
  `blocked:true`, `delivery_degraded` вызван.
- `tests/modules/mcp-tool-result.test.ts` — `isError`/`error` → `success:false`.
- `tests/plugin-scheduler-lock.test.ts` — busy и EACCES различимы, ошибка залогирована.
- `tests/modules/indexer/cache.test.ts`, `tests/documents/corpus.test.ts` —
  corrupt (`invalid`) vs absent, `load()` по-прежнему `null`.
- `tests/modules/session/checkpoint-io.test.ts` — `missing` vs `unreadable`.
- `tests/modules/indexer/watch.test.ts` — ошибка пересборки/старта логируется.
- `tests/webui/failopen-logging.test.ts` — index/run-agent/SSE/request-forward пишут в лог.
- `tests/llm/sse-bad-json.test.ts`, `tests/llm/provider-probe-log.test.ts`,
  `tests/modules/providers/preflight-log.test.ts`.

Точечный прогон: `bun test tests/modules tests/webui tests/llm`, затем `bun run quality`.
