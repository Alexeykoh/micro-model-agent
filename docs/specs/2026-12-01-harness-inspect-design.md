# Harness inspect: `mma harness show | diff | validate`

**Дата:** 2026-12-01 · **Ветка:** `docs/harness-inspect-spec` (от `dev`) · **Статус:** контракт до кода
**Задача:** H18.1 · **Опора:** [architecture v2](./2026-10-12-architecture-v2-design.md),
[system prompt: схема тулов](./2026-11-27-system-prompt-tool-cognition-design.md),
[gates](../agents/gates.md), [tools](../agents/tools.md)

## 1. Проблема и цель

Сейчас состав того, что реально уходит модели (system + схемы тулов + параметры),
восстанавливается только вручную: `session.jsonl` → событие `llm_request`, плюс `context` и
`session_start`. В вебе есть Trace, в CLI — нет. Из-за этого нельзя ответить на вопросы
«какой system ушёл в этом прогоне?», «чем харнесс этой сессии отличается от текущего?», «всё
ли собралось без потерь?» — без чтения JSONL глазами.

**Цель:** зафиксировать публичный CLI-контракт до кода — три read-only команды:

| Команда | Назначение |
| --- | --- |
| `mma harness show [--session <id>] [--json]` | один `HarnessView`: из сессии (что ушло) или live (что уйдёт сейчас) |
| `mma harness diff <a> <b> [--json]` | структурная разница двух `HarnessView` |
| `mma harness validate [--json]` | проверки live-сборки харнесса, exit code по результату |

**Не-цели:**

- нет вызовов LLM (ни одного токена наружу);
- нет записи: команды не создают сессий, не пишут `session.jsonl`/`meta.json`, не меняют конфиг;
- не меняются формат и события `session.jsonl` — только чтение существующих;
- нет редактирования промпта/тулов (это не `config set` и не `--force`);
- нет web-поверхности и REPL slash-команд в этой задаче;
- не трогаем `CHANGELOG.md` и версию (правило 10 AGENTS.md).

## 2. Поверхность CLI

```text
mma harness show [--session <id>] [--json]
mma harness diff <a> <b> [--json]
mma harness validate [--json]
```

`<id>`, `<a>`, `<b>` — токен источника:

- `live` — текущая сборка харнесса (bootstrap, без сессии);
- id сессии, его уникальный префикс или подстрока имени — так же, как резолвит
  `mma session export`/`diagnose` (`resolveSession` в `src/cli/session-commands.ts`).

`show` без `--session` = `show live`. `--session <id>` — синоним `show <id>`, отдельного
позиционного аргумента у `show` нет. Это позволяет `diff live ses_…` без флага «где live».

`--json` — **глобальный** флаг программы (`-j, --json` в `src/cli/commands.ts`), а не опция
подкоманды: объявлять второй `--json` нельзя (две галочки на один флаг; см. комментарий в
`src/cli/session-diagnose-command.ts`). Команда читает `program.opts().json`.

### 2.1 Почему top-level `mma harness`, а не `mma session show --harness`

| Аргумент | Следствие |
| --- | --- |
| `mma session show <id>` уже занят: печатает **метаданные** и usage. Добавление `--harness` перегружает одну команду двумя несовместимыми форматами (`--json` для меты vs `--json` для view). | новый top-level |
| `live`-режим **не имеет сессии**; `validate` вообще про текущую сборку, а не про файл сессии. Подкоманда `session` не может выразить источник без сессии. | новый top-level |
| `diff` сравнивает **два источника**, в том числе `live ↔ сессия`; подкоманда `session diff <a> <b>` подразумевает «обе — сессии». | новый top-level |
| Прецедент доменных существительных уже есть: `mma model certify`, `mma provider check`, `mma lsp …`, `mma session diagnose`. | `mma harness` вписывается в каталог |
| Новый top-level не создаёт сессию автоматически: `sessionNeededFor` (`src/cli/command-scope.ts`) включает автосоздание только для `web`/`meet`/`agents`. | read-only гарантирован без правки scope |

Регистрация: `buildHarnessCommands(program)` в `src/cli/harness-commands.ts`, вызов из
`createProgram` (`src/cli/commands.ts`). Хук one-shot exit навешивается рекурсивно — команды
завершаются кодом из `src/cli/exit-code.ts`.

## 3. `HarnessView` — модель данных

Один тип на все три команды; живёт в `src/modules/harness/types.ts` (модуль чистый, ядро
импортирует через `src/core/api/` — INV-3/4).

```ts
export type HarnessSourceKind = "session" | "live";
/** Насколько поле вообще восстановимо из источника. */
export type Coverage = "full" | "partial" | "names" | "count" | "none";

export interface HarnessSource {
  kind: HarnessSourceKind;
  /** Только session. */
  sessionId?: string;
  name?: string;
  /** Только session: `llm_request.requestId`. */
  requestId?: string;
  /** session: `llm_request.ts`; live: момент сборки. */
  ts: string;
  /** live: `config.provider.type`; session: `session_start.environment.provider.model` (поля `type` в `EnvironmentReport` нет). */
  provider?: string;
}

export interface HarnessBlock {
  label: string;
  priority: string;
  tokens: number;
  included: boolean;
}

export interface HarnessSystem {
  /** 16 hex SHA-256 — тот же коррелятор, что `systemHash()` в `src/llm/request-snapshot.ts`. */
  sha256: string;
  /** Длина полного system до клипа. */
  chars: number;
  /** Полный текст; отсутствует, если он не восстановим (клип без совпавшего хэша). */
  text?: string;
  clipped: boolean;
  /** live: `getSystemPromptInfo().tokenCount`; session: `context.systemTokens`, если есть. */
  tokens?: number;
  /** live: `resolveSystemBudget(config)`; session: `context.systemBudget`. */
  budget?: number;
  blocks: HarnessBlock[] | null;
}

export interface HarnessTool {
  name: string;
  /** ≤600 символов — тот же кап, что `SNAPSHOT_LIMITS.toolDescription`. */
  description?: string;
  descriptionClipped?: boolean;
  /** 16 hex от `JSON.stringify(parameters)`; нет в старых логах. */
  parametersSha256?: string;
  parametersChars?: number;
}

export interface HarnessSkills {
  available: number | null;
  names: string[] | null;
}

export interface HarnessMemory {
  preferences: number | null;
  files: Array<{ name: string; bytes: number }> | null;
}

export interface HarnessConfig {
  provider?: string;
  model?: string;
  contextWindow?: number;
  promptProfile?: string;
  defaultTags?: string[];
  alwaysOn?: string[];
}

export interface HarnessParams {
  model?: string;
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  reasoning?: string;
  toolChoice?: string;
}

export interface HarnessWarning {
  /** Стабильный код, английский snake_case; человеческий текст — через `t()`. */
  code: string;
  detail?: string;
}

export interface HarnessView {
  schema: "mma.harness/1";
  source: HarnessSource;
  coverage: {
    system: Coverage;
    blocks: Coverage;
    tools: Coverage;
    skills: Coverage;
    memory: Coverage;
    config: Coverage;
  };
  system: HarnessSystem;
  tools: HarnessTool[];
  params?: HarnessParams;
  skills?: HarnessSkills;
  memory?: HarnessMemory;
  config?: HarnessConfig;
  warnings: HarnessWarning[];
}
```

### 3.1 Провенанс полей: сессия vs live

| Поле | session snapshot | live |
| --- | --- | --- |
| `system.sha256/chars` | `llm_request.systemSha256` / `systemChars` | `systemHash(text)` / `text.length` |
| `system.text` | `llm_request.system` (клипнутый) либо `system`-событие при совпадении хэша (§4.3) | `agent.getSystemPromptInfo().text` |
| `system.clipped` | `true`, только если текст не восстановлен (клип без совпавшего хэша); восстановленный полный текст → `false` | всегда `false` |
| `system.tokens/budget` | `context.systemTokens` / `context.systemBudget` (последний до запроса) | `getSystemPromptInfo().tokenCount`, `resolveSystemBudget(config)` |
| `system.blocks` | `context.blocks` (§4.2) | `getSystemPromptInfo().blocks` |
| `tools[]` | `llm_request.tools[]` (`SnapshotTool`) | `ToolExecutor.getToolDefinitions(activeTags)` |
| `params` | `llm_request.params` + `model`/`stream` | тот же `SnapshotParams`, собранный из живого конфига |
| `skills` | `null` (в лог не пишется; `session_start.skills` фактически не заполняется) | `skillsModule.getAvailable()` |
| `memory` | `null` (в лог не пишется) | `memoryStore.getPreferences()` + размеры `errors/conventions/decisions/facts` |
| `config` | meta (`model`, `contextWindow`) + `session_start.environment` + `context` (partial) | `config` целиком (full) |

`coverage` — не косметика: **`diff` сравнивает только поля с покрытием, отличным от `none` на
обеих сторонах**. Иначе `diff live ses_…` врал бы «memory удалена», хотя в логе её просто нет.

## 4. Источники

### 4.1 Session snapshot

Источник — `session.jsonl` через `SessionManager.loadSessionLogWithStatus(id)`
(`src/modules/session/store.ts`), уже с расшифровкой при включённом шифровании и пропуском
битых строк.

Правила выбора:

- `llm_request` — **основной вызов агента**, а не буквально последний: после него в лог
  попадают служебные вызовы (генерация заголовка сессии, critic) с пустым `tools[]` и коротким
  `system`. Берём последний запрос с непустым `tools[]`; если тулов нет ни у одного — запрос с
  самым длинным `systemChars`; иначе последний. Он несёт `requestId`, `ts`, `system*`, `tools[]`,
  `params`.
- Расчёты по сообщениям (`message`, кап 8000; `total` 64000) в `HarnessView` **не входят**:
  view описывает харнесс (system/tools/окружение), а не диалог.
- `coverage.system = "full"` при наличии `llm_request`; `"partial"`, если взят fallback.

### 4.2 Присоединение `blocks`

`llm_request` не содержит разбивки блоков. Она берётся из ближайшего **предшествующего**
`context`-события с непустым `blocks` (на старте или по итерации — оба пишут
`ContextLogInfo.blocks`, `src/core/session-log-telemetry.ts`). Нет такого события —
`blocks: null`, `coverage.blocks = "none"`, warning `no_blocks`. Поля не синтезируются.

### 4.3 Fallback для старого лога и для клипа

Если `llm_request` нет (сессия до U20 или прогон без подписчика снимков):

- `system` собирается из последнего `system`-события: там лежит полный (после redaction и DLP)
  текст, `chars` и `sha256` (`systemEntry`, `src/core/session-log-messages.ts`);
- `tools` — из последнего `tool_defs` (`toolNames`, только имена), `coverage.tools = "names"`,
  `parametersSha256` отсутствует;
- `params` отсутствует;
- warning `no_llm_request`; exit code — **0** (старый лог легален, это не ошибка).

Если `llm_request.systemClipped === true`, полный текст берётся из `system`-события **только при
совпадении** `system.sha256` с `llm_request.systemSha256`. Важно: два хэша считаются по-разному
(`maskTokenIds(redactContextSecrets(x))` в событии против `maskTokenIds(x)` в снимке), поэтому
совпадение доказывает тождество, а расхождение — нет. Без совпадения: `text` отсутствует,
`clipped: true`, warning `system_clipped`. Никогда не склеиваем текст из разных ходов.

### 4.4 Live

`bootstrap()` даёт `agent`, `config`, `skillsModule`, `memoryStore`. Система — через публичный
шов `agent.getSystemPromptInfo()` (`src/core/agent/prompt-info.ts`: `text`, `tokenCount`,
`budget`, `excluded`, `blocks`) — это та же функция, что `/sysprompt` и стартовый лог. Схемы
тулов — `ToolExecutor.getToolDefinitions(activeTags)`, то есть ровно то, что уходит на провод,
а не сырой реестр. Никаких изменений состояния: команда только читает.

### 4.5 Коды warnings

`warnings` — стабильные английские snake_case коды; человеческий текст даёт CLI через `t()`:

| Код | Когда |
| --- | --- |
| `no_llm_request` | в логе нет `llm_request`, взят fallback по `system`-событию |
| `no_blocks` | нет предшествующего `context` с непустым `blocks` |
| `system_clipped` | system клипнут снимком и полный текст не восстановлен |
| `request_may_be_subagent` | после выбранного `llm_request` в логе есть `subagent`-события |
| `skills_not_logged` | session-источник, скиллы не пишутся в лог (`coverage.skills = "none"`) |
| `memory_not_logged` | session-источник, память не пишется в лог (`coverage.memory = "none"`) |

## 5. Формат вывода

Человеческий вывод — построчный, без boxed-панелей и без имён системных тулов (STYLE.md), один
глиф `◇` для предупреждений. Подписи — через `t()` (`en`/`ru` симметрично).

### 5.1 `show` — human

```text
harness  live  2026-12-01T18:20:11Z
system   8b1e4d0c7f2a9b31  9839 chars  tokens 1834/13107  blocks 9
         core: system              1019  critical  included
         agents-md: instructions   6619  high      included
         core: tool contract        180  high      included
         core: locked tool catalog  419  low       included
tools    19 schemas, 19 with parameters
params   model heretic/ornith-1.5-9b-uncensored, stream, maxTokens 4096, reasoning thinking
skills   12 available: mma-user-guide, mma-development, …
memory   preferences 4; facts 12, errors 3, conventions 5
config   heretic → ornith-1.5-9b-uncensored, window 131072, defaultTags [file, code]
```

```text
harness  session  ses_mwz8ov32_vkcrobjrvltswwrn  req_mwz8ov32_12  2026-11-28T09:14:02Z
system   8b1e4d0c7f2a9b31  9839 chars  clipped no  tokens 1834/13107
         agents-md: instructions   6619  high  included
         core: tool contract        180  high  included
tools    19 schemas, 19 with parameters
params   model heretic/ornith-1.5-9b-uncensored, stream, maxTokens 4096
skills   unknown — not recorded in session log
memory   unknown — not recorded in session log
config   heretic → ornith-1.5-9b-uncensored, window 131072
◇ skills and memory are not logged for sessions; use `mma harness show` (live)
```

Правила: `unknown` печатается при `coverage = "none"`, а не пустая строка; warnings — в конце
блоком `◇`, по одному коду на строку.

### 5.2 `diff` — human

```text
harness diff  live → ses_mwz8ov32_vkcrobjrvltswwrn
system   changed  3f2a9b1c7d4e8f02 → 8b1e4d0c7f2a9b31   chars 1819 → 9839 (+8020)
blocks   +1 −0 ~1
         + agents-md: instructions            6619 tokens
         ~ core: locked tool catalog          374 → 419 (+45)
tools    +0 −0 ~1
         ~ read_file   parameters 9c12f0aa31be7d54 → 77ab3c0e9d51f2a0 (+24 chars)
params   model heretic/ornith-1.5-9b-uncensored (same)
config   ~ contextWindow 131072 → 65536
unknown  skills, memory  (session side has no coverage)
identical: false
```

Порядок: `system` → `blocks` → `tools` → `params` → `skills` → `memory` → `config`.
Отсутствующая на одной стороне секция не считается изменением: она попадает в `unknown`.

### 5.3 `validate` — human

```text
harness validate
ok    config        heretic → ornith-1.5-9b-uncensored, window 131072
ok    system        builds: 1834/13107 tokens, 9 blocks
warn  blocks        core: locked tool catalog excluded (priority low)
ok    tools         19 schemas, 19 unique, 19 with parameters
ok    skills        12 available, loader clean
ok    memory        preferences + 4 files readable
result: ok with 1 warning
```

```text
harness validate
ok    config        heretic → ornith-1.5-9b-uncensored, window 131072
fail  system        prompt does not build: context manager has no history
fail  tools         write_file: parameters missing
ok    skills        12 available, loader clean
ok    memory        preferences + 4 files readable
result: 2 failed — exit 1
```

### 5.4 JSON

`show --json` печатает `HarnessView` как есть (`JSON.stringify(value, null, 2)` через
`writeMachineJson`, `src/output/machine.ts`). Никаких локализованных строк внутри: `code`,
`detail`, `label` — английские и стабильные; человеческий текст локализует CLI.

`diff --json`:

```json
{
  "schema": "mma.harnessDiff/1",
  "a": { "kind": "live", "ts": "2026-12-01T18:20:11Z" },
  "b": {
    "kind": "session",
    "sessionId": "ses_mwz8ov32_vkcrobjrvltswwrn",
    "requestId": "req_mwz8ov32_12",
    "ts": "2026-11-28T09:14:02Z"
  },
  "identical": false,
  "changes": [
    { "path": "system.sha256", "kind": "changed", "before": "3f2a9b1c7d4e8f02", "after": "8b1e4d0c7f2a9b31" },
    { "path": "system.chars", "kind": "changed", "before": 1819, "after": 9839 },
    { "path": "blocks.agents-md: instructions", "kind": "added", "after": { "tokens": 6619, "priority": "high" } },
    { "path": "tools.read_file.parametersSha256", "kind": "changed", "before": "9c12f0aa31be7d54", "after": "77ab3c0e9d51f2a0" }
  ],
  "unknown": [
    { "path": "skills", "a": "full", "b": "none" },
    { "path": "memory", "a": "full", "b": "none" }
  ]
}
```

`kind` ∈ `added | removed | changed`; `path` — точечный путь (`system.chars`,
`tools.<name>.parametersSha256`, `blocks.<label>`, `skills.names`, …).

`validate --json`:

```json
{
  "schema": "mma.harnessValidate/1",
  "ok": false,
  "checks": [
    { "id": "config.loads", "severity": "error", "status": "pass" },
    { "id": "system.builds", "severity": "error", "status": "fail", "detail": "prompt does not build" },
    { "id": "blocks.excluded", "severity": "warn", "status": "warn", "detail": "core: locked tool catalog" },
    { "id": "tools.unique", "severity": "error", "status": "pass" }
  ],
  "summary": { "pass": 3, "warn": 1, "fail": 1 }
}
```

`status` ∈ `pass | warn | fail`; `ok = (fail === 0)`. `severity` — максимальная строгость
проверки: `error` при провале даёт `status: "fail"`, `warn` — `status: "warn"`.

## 6. Exit codes

| Код | Когда |
| --- | --- |
| `0` | команда выполнена: `show`/`diff` построены, `validate` без `fail` (warnings допустимы) |
| `1` | только `validate`: хотя бы одна проверка `severity: "error"` провалена |
| `2` | usage/IO: неизвестный источник, неоднозначный или ненайденный id, нечитаемый `session.jsonl`, не загрузился конфиг |

`show`/`diff` **никогда** не возвращают 1: разница двух view — данные, а не ошибка
(`diff` сообщает её через `identical`). `fail(msg)` по умолчанию ставит 1, поэтому usage/IO
обязаны вызывать `fail(msg, 2)`. Провал `validate` печатает отчёт в stdout и ставит код через
`setExitCode(1)`, без `fail()` (иначе ошибка уйдёт в stderr и stdout останется пустым).

Неоднозначный префикс (совпал с двумя сессиями) — `2` с перечнем кандидатов: молча выбрать
первую значило бы показать харнесс не той сессии.

## 7. Совместимость и деградация

1. **Никаких миграций.** Команды читают `session.jsonl` как есть; формат не меняется, старые
   файлы остаются валидными.
2. **Нет `llm_request`** (сессии до U20, прогоны без подписчика снимков, часть web-путей) —
   fallback §4.3: `system` из события, `tools` только имена, `no_llm_request` как warning,
   exit 0.
3. **Нет `context.blocks`** — `blocks: null`, `coverage.blocks = "none"`, diff не сравнивает.
4. **Неизвестные типы и поля событий** игнорируются: forward-compat, не ошибка.
5. **Битые строки** пропускает сам `readLogEntries`; «нет файла» (`missing`) и «не прочитан»
   (`unreadable`) различаются через `loadSessionLogWithStatus` (INV-15). Второе — exit 2 с
   причиной, а не пустой успешный view.
6. **Шифрование сессий** обрабатывает стор; `harness` не знает про шифрование.
7. **`session_start.skills`** существует в типе, но в текущих путях (`session-start.ts`,
   `repl-banner.ts`) не заполняется — поэтому `skills` в snapshot равен `null`, а не 0.

## 8. Проверки `validate` (live)

| id | severity | Что проверяется | Источник |
| --- | --- | --- | --- |
| `config.loads` | error | конфиг загружен, `provider`/`model` заданы | `bootstrap()` |
| `system.builds` | error | `getSystemPromptInfo()` вернул непустой `text` | `agent.getSystemPromptInfo()` |
| `system.budget` | error | `tokenCount ≤ budget` | там же |
| `blocks.essential` | error | ни один `essential`-блок не попал в `excluded` | `excluded` |
| `blocks.excluded` | warn | есть выброшенные необязательные блоки | `excluded` |
| `tools.unique` | error | имена схем тулов уникальны | `getToolDefinitions` |
| `tools.empty` | error | схем тулов не ноль | там же |
| `tools.schema` | warn | у каждой схемы есть непустые `description` и `parameters` | там же |
| `skills.loader` | error | `skillsModule.health()` не `failed` | `SkillsModule.health()` |
| `memory.readable` | warn | файлы памяти читаются | `memoryStore` |
| `skills.not_logged` | — | не проверка: только предупреждение для session-view | — |

`validate` — про live. Валидация сессии не входит в поверхность: у сессии есть собственные
warnings в `show`, а её «правильность» — это `mma session diagnose`.

## 9. Риски и ограничения

1. **Клип system в снимке.** `SNAPSHOT_LIMITS.system = 12000`; `systemClipped`/`systemChars`
   показывают, что текст усечён, и полный system из `llm_request` не восстановим. Лечится
   только `system`-событием при совпадении хэша (§4.3). `show` обязан печатать `clipped`, а не
   выдавать усечённое за полное.
2. **Нет полного текста параметров тулов.** В логе только `parametersSha256` и
   `parametersChars`. `diff` может сказать «схема изменилась», но не «какое поле». Field-level
   diff требует нового поля в `llm_request` — отдельный контракт, отдельная спека.
3. **`llm_request` может принадлежать субагенту.** Субагент использует `ctx.sessionId` и тот же
   подписчик снимков, а в `LlmRequestSnapshot` нет признака субагента. «Последний `llm_request`»
   может оказаться запросом субагента. Документируем честно, выводим warning
   `request_may_be_subagent`, если после этого `requestId` в логе есть `subagent`-события.
   Поле-маркер — отдельный контракт `session.jsonl`.
4. **Хэши считаются после DLP/redaction.** Два разных секрета, замаскированные в один псевдоним,
   дадут одинаковый `sha256`: diff окажется «не изменилось». Это свойство защиты, а не баг.
5. **`system`-событие пишется один раз** (старт сессии). При смене `AGENTS.md`/модели посреди
   сессии событие устаревает; авторитетен `llm_request`, fallback — только при его отсутствии.
6. **Live = главный агент.** Live-view описывает систему/схемы основного агента; харнесс
   субагента (свой набор тегов и схема) им не описывается.
7. **Live `params` — срез конфига, а не точное тело запроса.** Дефолты
   (`DEFAULT_MAX_COMPLETION_TOKENS`, reasoning `auto` → effort, `toolChoice: auto`) подставляет
   провайдер при сборке тела. Поэтому `diff live ↔ session` может показать изменения `params`,
   которых не было. Точное совпадение — только через общий резолвер тела запроса.
8. **`bootstrap()` не бесплатен.** Live-команда поднимает модули (индексер, LSP-пробы и т.п.) —
   это секунды, но не запись. Команда завершается через one-shot exit-хук.

## 10. План реализации и гейты

Волна одна, всё read-only:

1. `src/modules/harness/types.ts` — типы §3.
2. `src/modules/harness/view-session.ts` — `buildHarnessViewFromSession(meta, entries)`, чистая
   функция (без FS: записи ей передаёт CLI).
3. `src/modules/harness/view-live.ts` — `buildHarnessViewLive(input)` (system info, tools,
   skills, memory, config).
4. `src/modules/harness/diff.ts` — `diffHarnessViews(a, b)` c учётом `coverage`.
5. `src/modules/harness/validate.ts` — проверки §8.
6. `src/cli/harness-commands.ts` — `buildHarnessCommands(program)`, регистрация в
   `src/cli/commands.ts`, ключи `cli.harness.*` в `src/i18n/en.json` и `ru.json`.

Гейты (новые тесты):

- `tests/harness/view-session.test.ts` — фикстура `session.jsonl`: с `llm_request`, без него,
  с клипом system и без `context.blocks`; проверка `coverage`/`warnings`.
- `tests/harness/diff.test.ts` — `live ↔ session`: добавленные/удалённые/изменённые tool-
  схемы, `unknown` для `skills`/`memory`, `identical`.
- `tests/harness/validate.test.ts` — pass/warn/fail и `summary`.
- `tests/harness/cli.test.ts` — JSON-ключи §5.4 и коды возврата §6 через `setExitCode`/
  `currentExitCode` (без `process.exit`).

Поведенческие гарантии: `mma harness` не пишет `session.jsonl` и не создаёт сессию
(`sessionNeededFor` для известной команды = `false`); тесты это фиксируют отсутствием файла.
Документация: эта спека + запись в `docs/README.md`/`docs/specs/README.md`; гейты —
`tests/docs-link-check.test.ts` и `tests/docs-consistency.test.ts`.

## 11. Открытые вопросы

1. Нужен ли `diff --exit-code` (как `git diff`), если `1` уже занят «validation failed»?
   Пока нет: `identical` в JSON достаточен; добавить позже отдельным решением.
2. Нужен ли `show --at <requestId>` для выбора не последнего запроса? Поверхность задачи
   фиксирует только `--session`; до появления запроса — не добавляем.
3. Маркер субагента в `llm_request` (`subagent`/`runId`) — отдельная спека `session.jsonl`;
   до неё warning `request_may_be_subagent` может быть ложноположительным.
4. Полный `parameters` в снимке (для field-level diff) — цена в объёме журнала; решать
   отдельно, только если реально понадобится.

## 12. Ссылки

- Код: `src/llm/request-snapshot.ts`, `src/modules/session/log-types.ts`,
  `src/core/session-logger.ts`, `src/core/session-log-messages.ts`,
  `src/core/session-log-telemetry.ts`, `src/modules/webui/session/log-api.ts`,
  `src/core/agent/prompt-info.ts`, `src/cli/session-commands.ts`, `src/cli/commands.ts`,
  `src/cli/exit-code.ts`, `src/cli/command-scope.ts`.
- Документация: [docs/README.md](../README.md), [tools](../agents/tools.md),
  [gates](../agents/gates.md), [testing](../agents/testing.md),
  [STYLE.md](../design/ui/STYLE.md).
- Спеки: [architecture v2](./2026-10-12-architecture-v2-design.md),
  [system prompt: схема тулов](./2026-11-27-system-prompt-tool-cognition-design.md).
