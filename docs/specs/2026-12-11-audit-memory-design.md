# Аудит памяти: ограниченные кеши, буферы и очистка сессий

_Дата: 2026-12-11. Ветка: `fix/audit-memory`. Статус: реализовано._

## 1. Что наблюдается

Аудит 2026-12-11 нашёл семь мест, где память процесса растёт без границы:
готовые фоновые индексы документов держат chunks вечно; кеш отсутствующих
мет сессий растёт от произвольных id; OTel-метрики копятся и не экспортируются,
а сетевые отказы экспорта молчат; stdio/SSE-буферы MCP не ограничены; ZIP
распаковывается без капов (zip-bomb); indexer/documents читают файл любого
размера; удаление сессии в сервисе чистит не все per-session структуры.

## 2. Контракт

Все лимиты — **константы модуля с тестовым оверрайдом**, а не новые ключи
конфига: это защита процесса, а не пользовательская настройка.

### 2.1 Documents jobs (`documents/jobs.ts`)

- Завершённая задача живёт в памяти не дольше `DOC_JOB_TTL_MS` (10 мин) и не
  более `DOC_JOB_MAX` записей (8); вытеснение — по времени завершения (LRU
  среди завершённых). Sweep выполняется на каждом `startIndexJob`/`getIndexJob`/
  `getIndexJobEntries`/`cancelIndexJob`.
- `teardownIndexJobs()` отменяет бегущие задачи и очищает реестр (teardown модуля).
- Идущие задачи не вытесняются.

### 2.2 Кеш отсутствующих мет (`session/list-cache.ts`)

- `missing` ограничен `MISSING_CACHE_MAX` (512) записей; при переполнении
  удаляется самая старая запись (порядок вставки `Map`).
- Истёкшие (по TTL) записи вычищаются при каждой записи.

### 2.3 OTel (`otel/adapter.ts`)

- `incMetric` агрегирует значения по ключу `name + отсортированные labels`:
  хранится `{name, value: сумма, count}`, а не массив событий.
- `flush()` экспортирует **и** спаны (`/v1/traces`), **и** метрики
  (`/v1/metrics`, OTLP JSON sum) и очищает оба буфера до отправки.
- Отказ сети или не-2xx — не молчание: `defaultOutputBus` пишет
  `module:otel` диагностику (`diagnostic: true`), экспорт остаётся fail-open.

### 2.4 MCP-буферы (`mcp/stdio-transport.ts`, `mcp/sse-transport.ts`)

- `CappedBuffer` копит неразобранный хвост и сигналит `overflow` при
  превышении `MCP_MAX_BUFFER_BYTES` (2 MiB).
- stdio: overflow → запрос отклоняется с понятной ошибкой, буфер сбрасывается,
  диагностика в `module:mcp`.
- SSE: overflow → поток прерывается (`AbortController`), диагностика в
  `module:mcp`; соединение помечается закрытым.

### 2.5 ZIP (`documents/handlers/zip.ts`)

- `readZip(bytes, limits?)` проверяет **до** распаковки: число записей
  (`maxEntries`, 10 000), заявленный распакованный размер записи
  (`maxEntryBytes`, 32 MiB) и сумму распакованного (`maxTotalBytes`, 64 MiB).
- `inflateRawSync` вызывается с `maxOutputLength` (остаток общего бюджета):
  фактический «bomb» упирается в лимит, а не в память.
- Превышение — понятная `Error` (всплывает через fail-open `documents.error`).

### 2.6 Per-file byte cap

- `documents/source.ts`: `fileSource(baseDir, raw, {maxBytes?})`, по умолчанию
  `MAX_DOCUMENT_BYTES` (64 MiB). Размер проверяется через `stat` до чтения и
  повторно после чтения (файл мог вырасти); превышение — i18n-ошибка
  `documents.file_too_large`.
- `indexer/walker.ts`: `maxFileBytes` (по умолчанию `DEFAULT_MAX_FILE_BYTES`,
  2 MiB); файлы больше лимита не читаются, `IndexResult.skipped` считает их,
  в лог идёт `env.index_skip_large`.

### 2.7 Удаление сессии в сервисе

Один путь `cleanupSession(s, id)` (`service/session-cleanup.ts`) для
`/v1/sessions/:id`, `/v1/host/sessions/:id` и `/delete`-команды:

- `pool.drop` (раннер и его usage-трекер), `envelopes.clear`;
- `subagentRuns.forgetSession`;
- `skills.dropSession`;
- `execModule.forgetSession` (best-effort);
- `tasks.forgetSession` — задачи сессии и их idempotency-ключи (usage живёт в
  `TaskRecord`);
- снятые detached-таймеры и висящие вопросы сессии.

## 3. Не-цели

- Новые ключи конфига для этих лимитов.
- Экспорт OTel-метрик по расписанию/фоновым таймером (только `flush()`).
- Изменение формата `session.jsonl`, REST/SSE-событий или фронтенда.

## 4. Тесты

| Файл | Что держит |
|---|---|
| `tests/documents/jobs-eviction.test.ts` | TTL/LRU завершённых задач, teardown, идущая задача не вытесняется |
| `tests/modules/session-list-cache.test.ts` | кап `missing`, вытеснение старого, TTL-очистка |
| `tests/otel/adapter-metrics.test.ts` | агрегация по name+labels, flush+clear обоих буферов, degraded-лог |
| `tests/modules/mcp/capped-buffer.test.ts` | cap и overflow-сигнал буфера |
| `tests/documents/zip-caps.test.ts` | кап записей, размера записи и общего распакованного |
| `tests/documents/source-cap.test.ts` | per-file byte cap источника |
| `tests/modules/indexer/walker.test.ts` | `maxFileBytes` + `skipped` |
| `tests/service/session-cleanup.test.ts` | единая очистка skills/subagentRuns/tasks/execModule |
