# Аудит WebUI/MCP (W2): command SSE, вопрос TTL, капы тела, untrusted MCP

**Дата:** 2026-12-11
**Ветка:** `fix/audit-webui-mcp-w2` (от `dev`)
**Тип:** patch-level (внутренние контракты WebUI/MCP; публичный REST/session.jsonl не меняется)
**Задача:** `LVD1PY`

---

## 1. Проблема

Остаток аудита 2026-12-11 по `src/modules/webui` и `src/modules/mcp`:

1. **daemon `command` SSE.** В локальном режиме событие несёт одну строку
   (`{type:"command", text}`), в daemon-режиме — массив `lines`. Клиент
   (`assets/js/sse.ts`) читает только `text`, поэтому вывод слэш-команд в
   daemon-режиме терялся.
2. **Висящий `question` без TTL.** `POST /api/answer` — единственный способ
   закрыть `askText`/`askChoice`; закрытый таб оставлял промис навсегда и
   блокировал слот сессии.
3. **Тело запроса до 768 МБ.** `Buffer[] → utf8` без ограничения
   параллельных чтений: tokenless loopback мог положить процесс OOM.
4. **Fire-and-forget без `.catch`.** `pushState` (асинхронный `getState`) и
   `finishTurn` (`refreshProviderCapabilities`) теряли отказ молча.
5. **`/api/processes/all` без скоупа.** Отдавал команды процессов чужих
   проектов/сессий.
6. **Auth-cookie без `Secure`/`Max-Age`.** Кука с токеном не имела срока и
   уходила по plain HTTP; daemon `GET /api/state` игнорировал `?session=`.
7. **MCP-результат как trusted.** Текст произвольного MCP-сервера входил в
   контекст без рамки — prompt injection.
8. **MCP transport/oauth мимо политики сети.** `http`/`sse`-транспорты и
   OAuth-refresh ходили сырым `fetch`, обходя SSRF/доменную политику.
9. **Скиллы.** Тела project/global-скиллов внедрялись в промпт verbatim;
   нечитаемый файл/каталог ронял bootstrap.
10. **Memory delete.** `deleteEntry`/`deleteEntriesMatching` собирали путь из
    `name` без `fileFor` — latent traversal.

## 2. Решение

### 2.1 Единый `command` SSE

`POST /api/command` в daemon-режиме (`daemon-api-routes.ts`) рассылает по
одному событию на строку: `{type:"command", ts, text}` — та же форма, что у
`makeWebCommands` (`chat/commands.ts`). Массив `lines` больше не отправляется.

### 2.2 TTL висящего вопроса

`webui/session/prompt-io.ts`:

- `ask()` ставит таймер `WEBUI_QUESTION_TTL_MS` (новый ключ в
  `src/config/timeouts.ts`, 5 минут). По истечении вопрос удаляется из
  `pendingQuestions`, резолвится `undefined`, рассылается SSE
  `question_timeout` и пишется диагностика `webui.question_timeout`
  (`logDegraded`, kind `degraded`).
- Ответ/`cancelPendingQuestions` снимают таймер (двойного резолва нет).
- При закрытии последнего SSE-клиента (`events-stream.ts`) висящие вопросы
  отменяются: отвечать больше некому, слот не должен висеть.

### 2.3 Капы тела

`runtime/http-body.ts`:

- `MAX_BODY_BYTES` снижен до **128 МБ** (было 768 МБ).
- Семафор одновременных чтений: не больше `MAX_CONCURRENT_BODY_READS = 2`.
  Переполнение — `BodyOverloadedError` → `429 {error:"too_busy"}` (маппинг в
  `webui/util.ts`), тело не буферизуется.
- Чтение декодирует чанки инкрементально (`StringDecoder`), без второй копии
  `Buffer.concat`.

### 2.4 Логи вместо молчания

- `session-status.ts` (`pushState`): `.catch` асинхронного `getState` пишет
  `webui.state.push` (`logDegraded`).
- `turns.ts` (`finishTurn`): `.catch` перепробы пишет `webui.provider_reprobe`.

### 2.5 Скоуп процессов

`GET /api/processes/all`:

- `?session=<id>` — только процессы этой сессии;
- без `session` — только процессы, чей `cwd` лежит внутри workspace
  (`s.workspace`). `ProcessApiState` получает `workspace`.

### 2.6 Auth-cookie и daemon state

- `setAuthCookie(res, s, {secure})` добавляет `Max-Age=604800` (7 дней) и
  `Secure`, когда TLS-сокет защищён (`req.socket.encrypted === true`).
  `x-forwarded-proto` без явной настройки reverse-proxy **не** доверяется.
- daemon `GET /api/state?session=<id>` передаёт id в `host.getState(session)`;
  `queuedIds`/`queued` строятся по выбранной сессии.

### 2.6a Гигиена токена в URL

- Document-навигация (`GET /` или `/index.html`, `Accept: text/html`) с
  `?token=<верный>`: выставляется auth-cookie и отдаётся `302` на тот же URL
  без `token` (остальные query-параметры сохраняются). `/api/*` и `/events`
  продолжают принимать `?token=` — EventSource не умеет заголовки.
- Клиентский bootstrap (`assets/js/api.ts`, авто при импорте `app.js`):
  `history.replaceState` убирает `token`, сохраняя остальные параметры и
  hash. Это страховка для статики/старого сервера.
- `mma web` печатает `cli.web_token_once`: токен в ссылке — одноразовый вход;
  сам токен остаётся случайным per-process (`generateWebToken`).

### 2.7 MCP — недоверенные данные

- `mcp/tool-result.ts`: `mcpToolOutcome(result, source?)` оборачивает **и
  успех, и ошибку** в существующую рамку `wrapUntrusted("mcp:<server>/<tool>",
  …)`; закрывающий тег экранируется.
- `mcp/module.ts` передаёт источник; вывод `connect`-плейсхолдера — тоже в
  рамке.
- `tools/executor-result.ts` — страховка: результат тула с тегом `mcp` без
  рамки оборачивается (`mcp:<tool>`), рамка переживает капы (`clipUntrusted`).

### 2.8 MCP transport/oauth — через политику сети

`http-transport.ts`, `sse-transport.ts`, `oauth.ts` используют
`fetchOutbound(url, "module:mcp", {operation, networkConfig}, init)`.
`MCPServerConfig` получает необязательное `network` (заполняет `MCPModule`
из `config.security.network`). Дефолт политики — SSRF/loopback запрещены;
локальный MCP-сервер требует `security.network.allowLoopback` (осознанный
opt-in, как у остального каркаса).

### 2.9 Скиллы

- `skills/catalog.ts`: тела скиллов `kind !== "builtin"` оборачиваются в
  `<untrusted-skill name=… source=…>`; закрывающий тег экранируется.
  Встроенные (подписанные) остаются как есть.
- `skills/loader.ts`: `readdirSync` и `readFileSync` в `scanDir` под
  per-entry `try/catch` — нечитаемый файл/каталог пропускается, bootstrap не
  падает.

### 2.10 Memory delete

`deleteEntriesMatching`/`deleteEntry` используют `this.fileFor(name)`;
неизвестная категория → `unknown memory category` (как read/append).

## 3. Границы

- Меняются `src/modules/webui/**`, `src/modules/mcp/**`,
  `src/modules/skills/**`, `src/modules/memory/store.ts`,
  `src/runtime/http-body.ts`, `src/config/timeouts.ts`, `src/cli/web-command.ts`,
  словари `src/i18n/{en,ru}.json`.
- Формат `session.jsonl`, конфиг-схема и REST-ответы (кроме перечисленных
  полей) не меняются. `CHANGELOG.md` не трогается.

## 4. Тесты

- `tests/webui/daemon-command-sse.test.ts` — daemon шлёт `text`-строки.
- `tests/webui/question-ttl.test.ts` — TTL → `undefined` + `question_timeout`;
  ответ снимает таймер.
- `tests/webui/http-body-caps.test.ts` — семафор/`BodyOverloadedError` →
  `429`, кап снижен.
- `tests/webui/state-push-catch.test.ts` — `pushState`/`finishTurn` пишут
  диагностику.
- `tests/webui-process-api.test.ts` — `/all` не отдаёт чужой `cwd`.
- `tests/webui-auth.test.ts` — `Secure`/`Max-Age`; daemon `?session=`.
- `tests/webui/token-url-hygiene.test.ts` — 302 без токена + cookie, API
  принимает `?token=`, Secure только по TLS, клиентский strip.
- `tests/modules/mcp-tool-result.test.ts` — рамка результата.
- `tests/tools/executor-result-mcp.test.ts` — страховка рамки.
- `tests/mcp-transport-policy.test.ts` — loopback MCP заблокирован без
  `allowLoopback`.
- `tests/skills-untrusted.test.ts` — рамка project-скилла; нечитаемый путь не
  роняет загрузчик.
- `tests/memory-store.test.ts` — delete* отвергает traversal.

## 5. Риски

- **Кап 128 МБ** урезает экстремальные вложения (10×50 МБ больше не
  проходят одним телом). Это осознанная цена против OOM.
- **MCP loopback по умолчанию запрещён**: локальные MCP-серверы требуют
  `security.network.allowLoopback=true`. Это согласовано с политикой
  `fetchOutbound` для webhook/OTel.
- **Cookie `Max-Age`** делает токен persistent в браузере (12 ч) — приемлемо
  для локальной панели; токен по-прежнему `HttpOnly; SameSite=Strict`.
