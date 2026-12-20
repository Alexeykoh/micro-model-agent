# Спека: полное разделение монолита UI / runtime

**Дата:** 2026-11-10 · **Статус:** foundation contract (норматив для Host/`mma serve`/тонких клиентов; enterprise-решение — [MMA Enterprise](./2026-12-19-mma-enterprise-design.md)) · **Ветка:** `feat/monolith-split`
**Предыдущая спека:** [`2026-11-09-daemon-wire-design.md`](./2026-11-09-daemon-wire-design.md) (волна -1)
**Источник идеи:** [`docs/ideas/2026-11-09-mma-enterprise-separate-version.md`](../ideas/2026-11-09-mma-enterprise-separate-version.md) §3.4, §4, §7, §13

> **Что это.** Целевой контракт разделения: один runtime-процесс (`mma serve`)
> и N UI-процессов (`mma`, `mma web`, `mma "prompt" --daemon`), связанных
> версионированным HTTP+SSE контрактом. Локальный режим остаётся in-process
> реализацией того же интерфейса `Host`.
>
> **Чего здесь нет.** Порядок реализации — в плане. Здесь — что правильно,
> какие инварианты должны быть истинны и какой контракт получает клиент.

---

## 1. Проблема

Три поверхности (`mma`, `mma web`, `mma serve`) собирают свой рантайм в своём
процессе. Фактически путей исполнения два: `mma web` и `mma` — независимые
Runtime-процессы с собственными `Agent`, `ToolExecutor`, `SessionManager`,
конфигом и workspace.

Конкретные места связности:

- `Host`/`HostBridge` привязаны к процесс-глобальному `defaultOutputBus`
  (`src/core/host.ts:156`, `src/cli/repl-host.ts:84`) — подписка на события
  не может пересечь границу процесса.
- `WebHost.submit` — заглушка (`src/core/web-host.ts:25-29`); веб-ход идёт
  мимо `Host`, через `RunPool` + `SessionRunner` + SSE
  (`src/modules/webui/module.ts:205-238`). Это второй путь запуска хода.
- `service` импортирует `RunPool` (`src/modules/service/state.ts:15`),
  egress (`server.ts:19`), body-хелперы (`http/respond.ts:7-8`), scrub
  (`runtime/event-bridge.ts:11`), `isLoopback` (`runtime/callback-url.ts:12`)
  из `webui` — модуль «веб» де-факто является слоем рантайма.
- `Repl` реализует `Host` сам и держит терминальное состояние вперемешку с
  агентным (`src/cli/repl.ts:61-115`).

Следствие: недоступны control plane с подписанной политикой, thin-режим,
отзыв доступа, централизованный аудит и разные клиенты одного демона.
Любой «enterprise-флаг» в монолите локально пропатчится.

## 2. Цель

**Один runtime-процесс и N UI-процессов.** UI-процесс не конструирует
`Agent`, `ToolExecutor`, `SessionManager`, `ConfigStore` и не владеет
workspace. Всё состояние хода, сессий и конфига живёт в runtime-процессе;
клиент — тонкий рендерер событий и отправитель команд.

Локальный режим (`mma` без демона) сохраняется как поведенческий эквивалент:
тот же интерфейс `Host`, но реализация `LocalHost` работает in-process.

## 3. Границы (non-goals)

В эту спеку **не** входит:

- **TUI.** Реализации нет; контракт проектируется так, чтобы TUI мог стать
  клиентом, но сам TUI — не эта спека.
- **Per-user identity, OIDC, tier/scopes.** Это enterprise-волна; уже есть
  долг `service-tier-scopes-control-plane` (`docs/agents/debt.md:43`).
- **Мульти-workspace на одном демоне.** Демон — silo с одним workspace.
- **Возобновление хода после падения демона.** Активный ход теряется;
  `checkpoint.json` восстанавливает счётчики для следующего хода.
- **Изменение job API `/v1/tasks`.** Оно остаётся обратно совместимым.
- **Перенос браузерного API на демон.** Браузер продолжает говорить с
  `mma web`; адаптер проксирует.
- **Удалённый sandbox.** `execution.profile: sandbox` исполняется на хосте
  демона; семантика на удалённом хосте не переопределяется.

### 3.1. Позиционирование: enterprise-standalone

Спека описывает **автономный standalone-демон**: один workspace, один
тенант, без каталога пользователей, control plane и Org-инфраструктуры.
Это не enterprise: по критериям
[`2026-11-05-mma-enterprise.md`](../ideas/2026-11-05-mma-enterprise.md) §16
«общий токен на всех» и «политика в файле конфигурации» — ровно standalone.

Задача спеки — дать **фундамент**, без которого enterprise не построить:
один runtime-процесс, тонкие клиенты, сетевой контракт, серверный
enforcement, сессии на диске, удалённый доступ. Поверх него следующим
слоем идут control plane (OIDC/SCIM, RBAC/ABAC, мульти-workspace),
подписанная политика с TTL, model gateway, credential broker, HA и админ UI
(§13 идеи о отдельной версии).

Чтобы standalone-решения не стали тупиком, контракт уже несёт
**расширения под enterprise**:

| Расширение | Сегодня (standalone) | Завтра (enterprise) |
|---|---|---|
| Workspace | один на демон, передаётся в запросе | мульти-workspace, выбор клиентом |
| Identity | токен процесса + `X-Mma-Principal` (метка) | OIDC-токен, per-user `actor` в аудите |
| Хранилище токена | файл 0600 / env | системное хранилище (keychain) как интерфейс |
| Локальный режим | разрешён по умолчанию | запрещается политикой (`host.allowLocal`) |
| Состояние | `RunPool`/кэши in-memory, сессии на диске | внешнее состояние, 2+ экземпляра (HA) |

## 4. Текущее состояние (AS-IS)

| Поверхность | Вход | Runtime | Состояние |
|---|---|---|---|
| `mma` (REPL) | `src/cli/main.ts` → `Repl` | в-processс `Agent` + `HostBridge` | терминал + агент в одном процессе |
| `mma web` | `src/cli/web-command.ts` → `startWebUi` | в-processс `WebHost` + `RunPool` + `SessionRunner` | браузер тонкий, сервер — рантайм |
| `mma serve` | `src/cli/service-command.ts` → `startAgentService` | в-processс `RunPool` + `SessionRunner` | job API `/v1`, сессии на диске |
| `mma "prompt"` | `src/cli/main-oneshot.ts` | в-processс `Agent` | локальный запуск |

С 2026-11-13 host wire: `/v1/host/state|submit|stream|interrupt|pause|resume|answer`,
тонкий `RemoteHost` поверх тех же job-прогонов и SSE (split W2).

С 2026-11-13 `Host` расширен (async `getState`, `subscribeEvents`, `HostEvent`),
`LocalHost` собирается в `src/core/local-host.ts`, REPL — его потребитель.

С 2026-11-13 общий рантайм-слой вынесен в `src/runtime/**` (`RunPool`,
`egress`, `http-body`, `scrub`, `tool-output`, `net`): `service` и `core`
больше не импортируют `modules/webui` (гейт `tests/arch/runtime-layer.test.ts`).

С 2026-11-14 (split W9) мета-канал (`meta`/`retract`/`critic`), картинки из
клипборда и `X-Mma-Locale` доезжают до тонких клиентов; `Host`-паритет и
сквозная интеграция «демон + два клиента» покрыты тестами.

Уже готово для wire: `SessionRunner` (`src/core/bootstrap/session-runner.ts`),
`HostStateSnapshot`/`buildHostState` (`src/core/host-state.ts`), `OutputEvent`
(`src/output/types.ts`), `PromptIO` (`src/tools/prompt-io.ts`), командный
каталог с `surfaces` (`src/core/commands/catalog.ts`), Agent Service API `/v1`
(`src/modules/service/`), чекпоинт/пауза на диске
(`src/modules/session/checkpoint*.ts`, `interrupt.ts`), протокол и токен
(`src/modules/daemon/protocol.ts`).

## 5. Целевая топология (TARGET)

```
┌────────────────────────── UI процессы ──────────────────────────┐
│  mma (REPL)          mma web (адаптер)       mma "prompt"        │
│  LineEditor          browser /api/* (as-is)  --daemon           │
│  Renderer            WebHost → RemoteHost    через job API /v1   │
│  history/complete    proxy → RemoteHost                          │
└──────────┬───────────────────┬──────────────────────┬────────────┘
           │ Host (interface)   │ HTTP+SSE /v1/host    │
           │ LocalHost          │ RemoteHost           │
           ▼                   ▼                      │
┌──────────────────────── runtime процесс ────────────────────────┐
│  mma serve (daemon)                                                │
│  SessionRunner · RunPool · ToolExecutor · ConfigStore · SessionStore │
│  Agent Service API /v1 (job + host) · SSE envelope                │
│  bearer token · tenant silo · optional TLS · workspace (silo)     │
└───────────────────────────────────────────────────────────────────┘
```

**Что остаётся на клиенте:** `LineEditor` (raw mode, DSR, history,
completion), `Renderer`/`Spinner`/`ThoughtBlock`/`BodyStream`, `plan-view`,
`action-log`, история ввода, комплитер, локаль, размер терминала,
keybindings.

**Что уезжает в демон:** петля агента, тулы и enforcement, сессии и их
история, конфиг, workspace, модули (indexer, LSP, MCP, memory, skills,
plugins), шина событий, резолверы HITL-вопросов, обработка изображений.

## 6. Контракт `Host`

`Host` (`src/core/host.ts`) — единственный интерфейс, который видит UI.
Существующий `Host` расширяется до полной поверхности:

```ts
interface Host {
  // ход
  submit(text: string, opts?: { images?: string[]; workspace?: string }): Promise<TurnHandle>;
  interrupt(sessionId?: string): void;
  pause(sessionId?: string): Promise<void>;
  resume(sessionId?: string): Promise<void>;
  answer(sessionId: string, questionId: string, answer: unknown): Promise<void>;
  executeCommand(line: string): Promise<void>;

  // состояние
  getState(sessionId?: string): Promise<HostStateSnapshot>;
  subscribeEvents(fn: (ev: HostEvent) => void): () => void;

  // сессии
  listSessions(): Promise<SessionSummary[]>;
  createSession(name?: string, opts?: { workspace?: string }): Promise<SessionSummary>;
  activateSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  getHistory(sessionId: string): Promise<SessionMessage[]>;
  getLog(sessionId: string): Promise<string>;

  // конфиг и модели
  getConfig(): Promise<ConfigSnapshot>;
  setConfig(key: string, value: unknown): Promise<ConfigEffect[]>;
  listModels(): Promise<ModelInfo[]>;
}
```

`workspace` в `submit`/`createSession` — параметр, а не свойство демона:
standalone передаёт единственный, enterprise будет передавать выбранный.

Две реализации:

- **`LocalHost`** — in-process. Обёртка над существующими `Agent`,
  `SessionManager`, `OutputBus`. Поведение совпадает с сегодняшним.
- **`RemoteHost`** — HTTP+SSE к демону. Тот же интерфейс, никакой
  самостоятельной логики хода.

`Repl` и `WebHost` становятся **потребителями** `Host`, а не его
реализациями. `HostBridge` (плагинный контракт) сохраняется, но его
`subscribeOutput` переводится на `subscribeEvents` выбранного транспорта.

**Событие хоста** — JSON-совместимое:

```ts
type HostEvent = {
  type: HostEventType;
  ts: number;
  sessionId?: string;
  source?: Source;          // INV-13: mma | module:<name> | tool:<name> | core
  data?: unknown;
};
```

Словарь событий — существующий веб-словарь: `text`, `meta`, `reasoning`,
`phase`, `tool_start`, `tool_end`, `plan`, `turn_end`, `retract`, `critic`,
`question`, `state`, `usage`, `log`, `llm_request`, `security`, `subagent`,
`command`, `sessions`, `config`, `models`, `files`, `index`, `update`,
`error`. Никакой процесс-глобального состояния в контракте нет.

На проводе `HostEvent` едет внутри `Envelope` (§7.2): `type` = имя события,
`data` = payload. `TurnHandle` — минимальный дескриптор хода
(`{ turnId, sessionId }`); `ConfigEffect` — существующий тип из
`src/config/effects.ts`.

## 7. Wire-контракт `/v1/host`

Интерактивная поверхность живёт в том же сервере, что и job API, но в
отдельном семействе путей `/v1/host/*` (тег `host` в OpenAPI). Job API
`/v1/tasks/*` не меняется.

### 7.1. Эндпоинты

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/v1/host/state?session=` | `HostStateSnapshot` + `workspace`, `version`, `protocol` |
| POST | `/v1/host/sessions` | создать/активировать сессию |
| GET | `/v1/host/sessions` | список сессий |
| DELETE | `/v1/host/sessions/:id` | удалить (409 при занятости) |
| POST | `/v1/host/sessions/:id/submit` | `{text, images?}` → `202` + `turnId` |
| GET | `/v1/host/sessions/:id/stream` | SSE: envelope + resume |
| POST | `/v1/host/sessions/:id/command` | `{line}` → `202`, вывод в SSE |
| POST | `/v1/host/sessions/:id/interrupt` | `202` |
| POST | `/v1/host/sessions/:id/pause` | `202` |
| POST | `/v1/host/sessions/:id/resume` | `202` |
| POST | `/v1/host/sessions/:id/answer` | `{id, answer}` → `202`/`409` |
| GET | `/v1/host/sessions/:id/history` | история сессии |
| GET | `/v1/host/sessions/:id/log` | хвост `session.jsonl` |
| GET | `/v1/host/sessions/:id/system-prompt` | системный промпт |
| GET | `/v1/host/sessions/:id/security` | security-журнал |
| GET | `/v1/host/sessions/:id/subagents` | субагенты |
| GET | `/v1/host/config` | конфиг |
| POST | `/v1/host/config` | запись ключа, возвращает эффекты |
| GET | `/v1/host/models` | список моделей |
| GET | `/v1/host/files`, `/git`, `/search`, `/lsp`, `/memory`, `/skills`, `/plugins`, `/setup`, `/index`, `/update` | веб-поверхность, проксируется адаптером (состав — по существующему веб-API) |

### 7.2. Транспорт и авторизация

- HTTP/1.1, `node:http` (работает и в Bun, и в Node-дисте). WebSocket нет.
- SSE — существующий `Envelope { v:1, seq, ts, type, sessionId, data }`
  (`src/modules/service/runtime/envelope.ts`); resume по `Last-Event-ID`
  и `?since=`; keep-alive; лимит клиентов; backpressure-destroy
  (переиспользуем `api/events-api.ts`).
- Авторизация — bearer-токен процесса (silo), `X-Mma-Tenant`,
  `X-Mma-Principal` (аудитная метка), `X-Mma-Locale` (локаль клиента).
- Ошибки — RFC 9457 `problem+json` (существующий `runtime/problem.ts`).

### 7.3. Версионирование

`PROTOCOL_VERSION` остаётся единым для сервера. Клиент при коннекте сверяет
major и отвергает несовместимый (fail-fast, существующий
`protocolCompatible`). Новые роуты обязаны иметь строку в
`openapi/operations.ts` (гвард `tests/service/openapi.test.ts`).

## 8. Модель сессии и HITL

- **Очередь:** per-session single-flight + FIFO — существующий `RunPool`.
  Любой клиент может писать в любую видимую сессию; ход ставится в очередь.
- **Вопросы:** `question`/`approve` — событие `question` рассылается всем
  подписчикам сессии; первый `answer` побеждает; TTL 30 мин; по таймауту
  тул получает ошибку и ход продолжается. Вопрос **не привязан к
  соединению**: переподключившийся клиент получает его из сессии.
- **Прерывание и пауза:** `interrupt` — кооперативная остановка на границе
  итерации; `pause`/`resume` — персистятся в `interrupt.json` и переживают
  рестарт демона.
- **Падение демона:** активный ход теряется. Клиент переподключается,
  получает `state` и историю; `checkpoint.json` восстанавливает счётчики
  для следующего хода. Возобновление с того же места не гарантируется и
  в эту спеку не входит.
- **Изображения:** клиент отправляет `images` в `submit`; демон хранит их
  в `images/` сессии и прикрепляет к ходу (существующий путь веба).

## 9. Локальный режим

- Конфиг `host.mode: local | daemon` (дефолт `local`) либо флаг `--daemon`.- `LocalHost` — существующее поведение: агент in-process, без сети.
- Демон стартует явно (`mma serve`). Автозапуск демона из `mma --daemon`
  не делаем: фоновый процесс должен быть явным (правило 8 AGENTS.md).
  Если демон недоступен — внятная ошибка с подсказкой `mma serve`.
- Локальный и удалённый режимы — один и тот же код UI; разница только в
  транспорте под `Host`.
- Режим можно запретить политикой: `host.allowLocal: false` (дефолт `true`)
  не поднимает `LocalHost` — клиент получает внятную ошибку «локальный
  режим запрещён политикой».

### 9.1. Поверхности команд

Каталог (`src/core/commands/spec.ts`) объявляет `surfaces`: `terminal`, `tui`,
`web`, `daemon`. `daemon` не добавляется по умолчанию — команда должна явно
разрешить headless-исполнение. Демон исполняет объявленные команды через
`/v1/host/sessions/:id/command`; остальные получают `terminal-only`.

- **Терминальными остаются:** `/wizard`, `/meet`, `/doctor`, `/image`,
  `/exit`, `/clear` — им нужен интерактивный ввод (`CommandInput`), клипборд или
  окружение локальной установки. `/doctor` диагностирует CLI-процесс;
  daemon-only `/diagnostics` — состояние runtime (модули, очередь, сессии).
- **`/run` исполняется демоном** как обычный ход (тот же `dispatchInteractive`).
- **`/image`** в thin-клиенте заменяется Ctrl+V: клиент читает клипборд и шлёт
  data-URL в `submit`; серверный `/image path` не вводится, чтобы не держать
  два способа вставки.
- Web-адаптер получает каталог из `GET /v1/host/commands` и показывает
  `terminal-only` пометкой, а не пустотой.

## 10. Web-адаптер

`mma web` сохраняет браузерный API (`/api/*`), ассеты, cookie-auth, rate
limit и рендеринг — браузер не меняется. Но вместо собственного рантайма
адаптер использует `Host`:

- `host.mode: local` — `LocalHost` (как сегодня);
- `host.mode: daemon` — `RemoteHost`, проксирование в `/v1/host/*`.

Следствие: `WebHost.submit` перестаёт быть заглушкой; веб-ход идёт через
`Host`, как и в REPL. Это устраняет второй путь запуска хода.

## 11. One-shot

`mma "prompt"` по умолчанию остаётся локальным (CI, скрипты, офлайн).
`--daemon` маршрутизирует запуск через job API `/v1/tasks` — отдельный
Host-контракт для этого не нужен.

## 12. TLS, авторизация, workspace

- **TLS:** optional in-app. `service.tls.cert` / `service.tls.key`; если не
  заданы — HTTP. Клиент говорит `https://` по конфигурации
  (`MMA_DAEMON_URL` или `--daemon <url>`).
- **Bind:** loopback — как сейчас (токен опционален для локальной
  разработки). Нелупбэк — обязателен токен **и** TLS; иначе отказ при
  старте. TLS может терминировать доверенный ingress — тогда явный
  `service.tls.terminatedByProxy` (env `MMA_SERVICE_TLS_PROXY`).
- **Авторизация:** токен процесса (silo). `X-Mma-Principal` — аудитная
  метка. Per-user — позже (enterprise).
- **Workspace:** один на демон, фиксируется при старте (`--project` или
  cwd). Клиент не выбирает и не создаёт; он читает `state.workspace` и
  показывает его. В запросе передаётся `workspace` (сегодня — единственный,
  завтра — выбор из доступных). Локально cwd клиента и workspace демона
  совпадают; для удалённого это принципиально: cwd клиента не имеет
  значения.
- **Токен:** `~/.mma/daemon.token` (0600) или `MMA_DAEMON_TOKEN`. Смена
  токена требует рестарта демона (as-is, документируется). Хранилище
  токена — интерфейс с реализациями file и keychain; keychain включается
  конфигом, чтобы не держать секрет в файле.

## 13. Локаль

- Локаль — свойство клиента: заголовок `X-Mma-Locale` на каждый запрос.
- Демон хранит локаль в `AsyncLocalStorage` и использует её для
  пользовательского вывода в этом запросе/сессии.
- Модельные промпты не локализуются (язык модели не зависит от UI).
- Процесс-глобальный `i18n` устраняется; это отдельная волна рефакторинга
  с риском регрессий в CLI-строках.

## 14. Обратная совместимость

- Job API `/v1/tasks/*` не меняется; 27 тестов `tests/service/*` остаются
  зелёными.
- Существующие сессии на диске читаются как раньше; миграция не нужна.
- `mma` без демона ведёт себя как сегодня.
- Новые роуты добавляются в `operations.ts`; новые типы событий — в
  `EVENT_TYPES` (гвард `tests/service/contract.test.ts`).
- Волна -1 (`daemon/protocol.ts`) остаётся: `PROTOCOL_VERSION`, токен,
  `DaemonClient` расширяется до полноценного `RemoteHost`.

## 15. Путь к цели (волны)

Порядок и шаги — в плане. Здесь — только назначение волн; каждая волна
отдельной веткой с зелёными `bun test` + `bun run quality`.

| Волна | Назначение |
|---|---|
| W0 | Вынести общий рантайм-слой (`RunPool`, egress, body, scrub, `PlanSnapshot`) из `webui` в нейтральный слой; `service` перестаёт зависеть от `webui`. Поведение не меняется. **Закрыт 2026-11-13** (`refactor/runtime-layer-split`, `src/runtime/**`). |
| W1 | Контракт `Host`: `LocalHost`, async `getState`, транспорт-нейтральная подписка `subscribeEvents`. REPL переходит на `Host` (local by default). `RemoteHost` — вместе с W2: нужен wire `/v1/host/*`. **Закрыт 2026-11-13** (`feat/host-local`, `src/core/local-host.ts`, `tests/core/local-host.test.ts`). |
| W2 | Интерактивный wire `/v1/host/*`: state, submit, stream, interrupt, pause/resume, answer. **Закрыт 2026-11-13** (`feat/host-wire`): `src/modules/service/api/host-api.ts`, `RemoteHost` (`src/modules/daemon/remote-host.ts`). `command`/history/config/sessions — с W3 (нужны CommandServices/сессии на клиенте). |
| W3 | REPL thin-клиент: полный `RemoteHost`, терминальный рендер на клиенте, slash-команды по wire, изображения, локаль. **W3a закрыт 2026-11-13** (`feat/host-read`): сессии/history/log по wire + методы `Host`/`RemoteHost`. **W3b-1 закрыт 2026-11-13** (`feat/host-config`): `GET /v1/host/config` и `/v1/host/models`, кеш моделей в `src/runtime/model-cache.ts`, реестр конфига в `src/runtime/config-view.ts`. **W3b-2 закрыт 2026-11-13** (`feat/host-config-write`): `POST /v1/host/config` через общий `applyConfigWrite` (`src/runtime/config-write.ts`). **W3b-3 закрыт 2026-11-13** (`feat/host-command`): `POST /v1/host/sessions/:id/command` с серверным подмножеством (`help/status/sessions/model/config/stop/pause/resume`); `Host.executeCommand` возвращает `{ok, output[]}`. **W3b-4 (thin-REPL MVP) закрыт 2026-11-13** (`feat/daemon-repl`): `mma --daemon <url>` (`src/cli/daemon-repl.ts`) — клиент без `Agent`/`SessionManager`, рендер `text.delta`/`reasoning.delta`/`tool.start|end` через `Renderer`, вопросы `question` → `answer`, локальные `/help|/clear|/exit`, остальные команды по wire. Живой прогон против демона: connect → `/status` → `/config get model` → `/exit`, exit 0. **W3b-5 закрыт 2026-11-13** (`feat/host-images`): `images` в `POST /v1/host/sessions/:id/submit` (data-URL, ≤10, ≤70 МБ), `TaskRecord.images` → `contextManager.addPendingImage`, `RemoteHost.submit` передаёт картинки. Остаток W3: паритет рендера и полного каталога команд. |
| W4 | Web-адаптер: проксирование `/api/*` в `/v1/host/*` в режиме daemon. **W4a закрыт 2026-11-13** (`feat/web-daemon`): `mma web --daemon-url <url>` (`webui/daemon-api.ts`, `webui/daemon-module.ts`), host-покрытые маршруты (state/message/answer/interrupt/pause/resume/command/sessions/history/log/config/models), SSE-маппинг событий. **W4b-1 закрыт 2026-11-13** (`feat/web-files`): `GET /v1/host/files` + прокси `/api/files`, общий джейл/игноры в `src/runtime/workspace-fs.ts`. **W4b-2a закрыт 2026-11-13** (`feat/web-git`): read-only git (`/v1/host/git`, `/git/changes`, `/git/diff`) + прокси; SSE-поток `RemoteHost` вынесен в `remote-host-events.ts`. **W4b-2b закрыт 2026-11-13** (`feat/web-memory`): `/v1/host/memory` и `/v1/host/skills` + прокси, общий `src/runtime/memory-view.ts`; модули памяти/скиллов проброшены в `mma serve`. **W4b-2c закрыт 2026-11-13** (`feat/web-misc`): `/v1/host/setup`, `/index`, `/lsp`, `/lsp/doctor` + прокси; модули индексора/LSP проброшены в `mma serve`. **W4b-3 закрыт 2026-11-13** (`feat/web-plugins`): `/v1/host/plugins` (+ MCP view в runtime) и прокси. **W4b-4 закрыт 2026-11-13** (`feat/web-update`): `/v1/host/update` + прокси, апдейтер живёт в `mma serve`, SSE-событие `update`. |
| W5 | One-shot `--daemon` через job API. **Закрыт 2026-11-13** (`feat/daemon-oneshot`): `mma "prompt" --daemon <url>` → `POST /v1/sessions/:id/tasks` + poll `/v1/tasks/:jobId` (`modules/daemon/remote-tasks.ts`), общий `resolveDaemonSession`. |
| W6 | TLS и удалённая закалка: in-app TLS, требования к нелупбэк-биндцу, ротация токена, фикс `deploy/Dockerfile.service`. **Закрыт 2026-11-13** (`feat/daemon-tls`): `service.tls.cert|key`, `terminatedByProxy`/`MMA_SERVICE_TLS_PROXY`, `--rotate-token`, `MMA_CONFIG_DIR=/data/mma` в образе. |
| W7 | Документация, реестр долгов, удаление устаревших заглушек. **Закрыт 2026-11-13** (`docs/w7-cleanup`): docs/architecture и README синхронизированы, mcp-обёртка удалена, паритет зафиксирован в реестре долгов. |
| W8 | Паритет тонких клиентов: авто-реконнект SSE и рендер plan/usage в thin-REPL. **Закрыт 2026-11-14** (`feat/daemon-parity`): `RemoteEventStream` переподключается с `Last-Event-ID`, `daemon-repl-render.ts` печатает шаги плана и usage. Остаток паритета — реестр долгов. |
| W9 | Паритет мета-канала, картинок и локали. **Закрыт 2026-11-14** (`feat/daemon-parity-gaps`): `onMeta` → SSE `meta`/`retract`/`critic` (event-bridge, `daemon-events`, thin-REPL), Ctrl+V читает клипборд и шлёт data-URL в submit, `X-Mma-Locale` на каждом запросе + `runWithLocale` (ALS) на сервере, общий набор тестов `Host` — `tests/host-parity.test.ts`, сквозная интеграция на двух клиентах/вопросе/переподключении/FIFO — `tests/daemon-integration.test.ts`. Остаток — каталог команд (закрыт в W12). |
| W10 | Один путь хода и полнота web-поверхности. **W10a закрыт 2026-11-14**: `POST /api/message` → `Host.submit` → общий `submitTurnFromHost` (INV-S2), `HostBridgeSubmitOptions` несёт `sessionId`/`clientTz`. **W10b закрыт**: SSE `log` (мост `OutputBus`), `subagent` (живой стор вынесен в `src/runtime/subagent-runs.ts`), картинки тулов (`tool.end` + `/v1/host/sessions/:id/images/:name`). **W10c закрыт**: `/v1/host/sessions/:id/{system-prompt,security,subagents}`, `/v1/host/search`, `/v1/host/file`, `/v1/host/sessions/:id/queue[/cancel|edit|start]` + прокси адаптера; общие выборки вынесены в `src/runtime/{security-view,file-search,file-view}.ts`. |
| W11 | Паритет панелей настроек. **Закрыт 2026-11-14**: `/v1/host/providers`, `/mcp`, `memory` (CRUD), `plugins` (тумблер/settings/reload), `lsp` (таблица/правка/check/check-changed/doctor с SSE `lsp`), `setup` (apply/probes/scan/locale) + прокси адаптера; event-словарь дополнен `lsp`, `setup_done`. Чистые операции — в runtime (`providers-*`, `mcp-write`, `lsp-settings`, `setup-input`, `setup-policy`, `persist-config`). Гварды: `tests/service/host-settings-wire.test.ts`, `tests/webui-daemon-adapter.test.ts`, e2e `tests/e2e-separation.test.ts`. |
| W12 | Каталог команд на проводе. **Закрыт 2026-11-16**: серверный реестр (`modules/service/runtime/commands*.ts`) исполняет `core/commands/spec.ts` через `/v1/host/sessions/:id/command` — help/status/config/model/provider/context/reasoning/verbose/security, сессии/export/memory/sysprompt/map/lsp/skill/plugins/reload; интерактивные (`wizard/meet/run/image/doctor/exit/clear`) отвечают явной ошибкой `terminal-only`. `/v1/host/commands` отдаёт каталог с доступностью; thin-REPL `/help` и web `/api/commands` читают его у демона. Гвард: `tests/service/host-command-catalog.test.ts`. |
| W13 | Полировка границ. **Закрыт 2026-11-16**: `service.detachedTurnGraceMs` (дефолт 0) — окно переподключения отвязанного interactive-хода с событиями `task.detached/attached/detached_timeout` (thin-REPL на выходе кооперативно останавливает ход); `surfaces: ["daemon"]` в каталоге вместо списка `TERMINAL_ONLY`; `/run` исполняется демоном, daemon-only `/diagnostics` (не `/doctor`); i18n-аудит: гвард `tests/arch/i18n-module-level.test.ts` + [i18n-locale.md](../agents/i18n-locale.md); решение по терминальным командам — §9.1. Гварды: `tests/service/detached-turn.test.ts`, `tests/service/host-command-catalog.test.ts`. |

## 16. Тестирование и гейты

- **Contract:** каждый `/v1/host` роут — строка в `operations.ts`; каждый
  тип события — в `EVENT_TYPES`; envelope/SSE resume/auth/locale — тесты.
- **Интеграция:** реальный демон (spawn `startAgentService` in-process или
  подпроцессом) — connect, submit, stream, interrupt, question/answer,
  reconnect, два клиента на одной сессии, рестарт демона.
- **Паритет:** `LocalHost` и `RemoteHost` проходят один набор тестов
  (`Host` behavior suite).
- **Web-адаптер:** паритет браузерного API в local и daemon режимах.
- **Гейты репозитория:** file-size ≤300, module-boundaries, outbound-policy
  (новый `fetch` в `RemoteHost` — в allowlist), observability-coverage,
  coverage (funcs ≥87, lines ≥90), debt-register.

## 17. Инварианты разделения

- **INV-S1. Один runtime.** UI-процесс не конструирует `Agent`,
  `ToolExecutor`, `SessionManager`, `ConfigStore` и не владеет workspace.
- **INV-S2. Один интерфейс.** Все UI-поверхности зависят от `Host`;
  транспорт выбирается конфигом. Нет второго пути исполнения хода.
- **INV-S3. Сериализуемость.** Всё, что уходит по wire, — JSON-совместимое
  событие с `source`; процесс-глобальное состояние в контракте запрещено.
- **INV-S4. Сессия принадлежит демону.** Клиент не хранит историю, конфиг
  и сессии локально (кроме терминального UI).
- **INV-S5. Вопрос не привязан к соединению.** HITL-вопрос живёт в сессии,
  TTL 30 мин, доставляется любому подписчику; первый ответ побеждает.
- **INV-S6. Ход не возобновляется.** Падение демона теряет ход;
  `checkpoint.json` восстанавливает счётчики для следующего хода.
- **INV-S7. Локальный режим — тот же контракт.** `LocalHost` и
  `RemoteHost` реализуют один `Host`; локальное поведение не меняется.
- **INV-S8. Версионирование.** Клиент отвергает несовместимый major;
  job API `/v1/tasks` не меняется.
- **INV-S9. Enforcement в точке исполнения.** Allowlist, scope, SSRF и
  rate-limit применяются в `ToolExecutor` в демоне; клиент не может их
  обойти.
- **INV-S10. Локаль — свойство клиента.** `X-Mma-Locale` на каждый запрос;
  модельные промпты не локализуются.
- **INV-S11. Контракт расширяем под enterprise.** Workspace, identity и
  хранилище токена — параметры/интерфейсы, а не зашитые в контракт
  догмы; переход к control plane не ломает `/v1/host`.

## 18. Риски

1. **Локаль per-request.** `i18n` процесс-глобальный; перевод на ALS может
   задеть все CLI-строки. Митигация: волна отдельно, сначала аудит
   использований `t()`.
2. **Извлечение рантайм-слоя.** `RunPool`/egress/body/scrub живут в `webui`;
   перенос задевает `tests/webui-*` и `tests/service/*`. Митигация: W0 без
   изменения поведения, только перемещение файлов.
3. **Объём веб-поверхности.** Адаптеру нужен весь веб-API. Митигация:
   проксирование, а не переписывание; браузер не меняется.
4. **Жизненный цикл демона.** Кто стартует/останавливает, где логи, как
   ротация токена. Митигация: явный `mma serve`, документация в runbook;
   попытка автозапуска отложена.
5. **Паритет рендеринга.** Терминальный рендерер должен выглядеть так же,
   как сегодня, но получать события по сети. Митигация: переиспользовать
   словарь веб-событий и существующий `Renderer`.
6. **Сломанный `deploy/Dockerfile.service`.** `CMD` указывает на
   `src/index.ts` вместо CLI-входа. Митигация: исправить в W6.
7. **HA и мульти-инстанс.** `RunPool`, очереди и кэши — in-memory; один
   демон не HA. Митигация: сессии уже на диске, внешнее состояние и
   реплики — следующий слой (enterprise production, §3.1).

## 19. Критерии готовности

- `mma` работает без демона (local) и с демоном (`--daemon`) с одинаковым
  поведением; паритет покрыт тестами.
- `mma web` в режиме daemon проксирует в `/v1/host/*`; браузерный API не
  изменился.
- `mma "prompt" --daemon` исполняется через job API.
- Демон переживает закрытие клиента; сессия и история на диске; вопрос
  доставляется переподключившемуся клиенту.
- Два клиента на одной сессии: FIFO, вопросы всем, первый ответ побеждает.
- Удалённый доступ: TLS + токен; нелупбэк-бинд без них отказывает.
- Локаль клиента не влияет на другие клиенты; модельные промпты не
  локализованы.
- Гейты: `bun test`, `bun run quality`, coverage, file-size, module
  boundaries, outbound-policy — зелёные.
- Документация: `docs/agents/service-api.md`, `docs/agents/architecture.md`,
  `deploy/RUNBOOK.md` описывают разделение; TODO и реестр долгов обновлены.
