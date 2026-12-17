# Плагины MMA

Плагины перехватывают события агента: жизненный цикл сессии, вызовы LLM, выполнение тулов и UI-вывод (тул-карточки, спиннер, стриминг текста). Один плагин может подписаться на любое количество хуков.

> Источник правды — `AgentPlugin` в `src/modules/types.ts` и диспетчер `src/modules/plugins/manager.ts`.

## Где лежат плагины

| Каталог | Область | Описание |
|---------|---------|----------|
| `src/modules/plugins/builtin/` | встроенные | `lint-on-write`, `notify` — всегда загружены; `telegram-notify` — встроен, выключен по умолчанию (`DEFAULTS.plugins.disabled`) |
| `~/.mma/plugins/` | глобальные | для всех проектов пользователя |
| `<project>/.mma/plugins/` | проектные | только для этого проекта |

Плагин — файл (или папка с entry-файлом), экспортирующий объект `AgentPlugin`:

```ts
// ~/.mma/plugins/my-stats.ts
export default {
  name: "my-stats",
  onToolEnd(ctx, call, result, durationMs) {
    ctx.logger.info(`[my-stats] ${call.name} → ${durationMs}ms`);
  },
};
```

Допустимы `export default` и `export const plugin = {...}`. Файлы `.ts` работают под Bun, под обычным Node — только `.js`.

### Папки-плагины

Лоадер поддерживает два варианта размещения:

- **Отдельный файл** — `trace-server.ts` / `trace-server.js` прямо в корне каталога плагинов.
- **Папка** — подкаталог с entry-файлом. Entry ищется по порядку: `plugin.ts` → `plugin.js` → `index.ts` → `index.js`. Остальные файлы папки (хелперы, ассеты) загружаются entry-файлом через обычные относительные импорты:

```
~/.mma/plugins/trace-server/
├── plugin.ts      # entry — экспортирует AgentPlugin, импортирует остальное
├── page.html      # ассеты рядом с entry (читаются через import.meta.url)
├── context.ts
├── plans.ts
└── server.ts
```

Копирование папки-плагина = скопировать весь каталог целиком. Папки без entry-файла пропускаются.

## Интерфейс

```ts
interface AgentPlugin {
  name: string
  version?: string           // semver: дедуп (выигрывает старшая) + показ в UI
  minMmaVersion?: string     // несовместимые пропускаются загрузчиком
  description?: string       // человеческое описание, 1–2 строки
  author?: string            // автор или организация
  homepage?: string          // только http(s)
  permissions?: PluginPermission[]  // декларация прав (см. «Права — не защита»)
  provides?: { tools?: string[]; hooks?: string[] }
  priority?: number          // больше = раньше (по умолчанию 0)
  isBuiltin?: boolean
  onLoad?(ctx): void | Promise<void>   // один раз при загрузке; регистрация заданий
  onBuildPrompt?(): string | null
  onBeforeThink?(ctx): void
  onAfterThink?(ctx, response: LLMResponse | null): void
  onBeforeFinal?(ctx, text: string): string | null | Promise<string | null> // veto финала; непустая строка — причина
  onBeforeTool?(ctx, call: ToolCall): boolean | Promise<boolean>
  onAfterTool?(ctx, call, result: ToolResult): void | Promise<void>
  onToolCall?(ctx): void
  onError?(ctx, error: Error): void
  onSessionStart?(ctx): void
  onSessionEnd?(ctx): void
  onPhase?(ctx, phase: 'thinking' | 'done'): void
  onToolStart?(ctx, call: ToolCall): void
  onToolEnd?(ctx, call, result, durationMs: number): void
  onText?(ctx, chunk: string): string | void
  onMeta?(ctx, chunk: string): string | void
  onTurnEnd?(ctx, summary: TurnSummary): void
  onWebAction?(ctx, req: WebActionRequest): void | Promise<void>  // клик по кнопке UI-блока
}
```

Типы (`AgentPlugin`, `HostBridge`, `TurnSummary`, `PluginRecord`, `PLUGIN_PERMISSIONS`,
`UiNode`, `UiBlock`, `WebUiBridge`, `WebActionRequest`) экспортируются из корня пакета —
можно импортировать и не дублировать контракт:

```ts
import type { AgentPlugin } from "micro-models-agent";
```

### Расписание задач

Плагин может зарегистрировать callback, который MMA вызывает по расписанию — без активной
сессии (работает в `mma web`, `mma serve`, REPL). Задания переживают перезапуск: их спецификации
лежат в `<MMA_CONFIG_DIR>/scheduler.json`, а callback привязывается заново при загрузке плагина.

```ts
export default {
  name: "daily-digest",
  permissions: ["schedule"],
  onLoad(ctx) {
    ctx.scheduler.register({
      id: "digest",
      cron: "0 9 * * *",        // или every: "5m" / "1h" / миллисекунды
      timezone: "UTC",
      overlap: "skip",          // по умолчанию: не запускать, пока прошлый тик в полёте
      callback: (tickCtx) => {
        tickCtx.logger.info("тик задания");
      },
    });
  },
} satisfies AgentPlugin;
```

`ctx.scheduler` доступен в `onLoad` и в момент тика; методы `cancel/pause/resume/run/list`
принимают локальный `id` и скоупируются именем плагина — чужое задание изменить нельзя.
Задания без живого владельца переходят в состояние `orphan` и **не исполняются**.

Если callback вызывает модель через `tickCtx.hostBridge.submit()`, у задания обязан быть явный
`sessionId` — иначе вызов отклоняется. Действуют лимиты `plugins.scheduler.maxModelCallsPerRun`
(3) и `maxModelCallsPerHour` (20). Это guardrail для честного плагина, а не песочница: плагин —
доверенный in-process код и может импортировать LLM-клиент напрямую.

Подробности контракта — `docs/specs/2026-12-05-plugin-scheduler-design.md`.

### Метаданные

`description`, `author`, `homepage`, `permissions` — **необязательные**. Их отсутствие даёт
предупреждение в логе и в UI, но не мешает регистрации: плагин из 8 строк и оба примера в
`examples/plugins/` работают как раньше. Единственное жёсткое требование — валидное `name`
(`^[a-z0-9][a-z0-9._-]{0,63}$`).

`provides.hooks` ядро вычисляет само; `provides.tools` заполняется, когда плагин отдаёт тулы.

Плагин с необязательными метаданными (описание для пользователя):

```ts
// ~/.mma/plugins/lint-on-commit.ts
import type { AgentPlugin } from "micro-models-agent";

export default {
  name: "lint-on-commit",
  version: "1.0.0",
  description: "Гоняет линтер после каждой записи файла.",
  author: "alexe",
  homepage: "https://github.com/alexe/mma-lint-on-commit",
  permissions: ["process", "fs:read"],
  onAfterTool(ctx, call, result) {
    if (call.name !== "write_file") return;
    ctx.logger.info("lint skipped — подключите линтер");
  },
} satisfies AgentPlugin;
```

## Настройки плагина: манифест + свой файл + подстраница

Плагин может объявить манифест настроек — массив `settingsSchema`. Значения
живут в **своём файле** рядом с плагином и показываются на подстранице
в панели настроек `Plugins · MCP` (шестерёнка в строке плагина):

```ts
// ~/.mma/plugins/greeter/plugin.ts
import type { AgentPlugin } from "micro-models-agent";

export default {
  name: "greeter",
  settingsSchema: [
    { key: "greeting", type: "string", title: "Приветствие", default: "hi" },
    { key: "retries", type: "number", min: 1, max: 9, default: 3, group: "Лимиты" },
    { key: "mode", type: "enum", enum: ["fast", "slow"], default: "fast" },
    { key: "token", type: "string", secret: true },
  ],
} satisfies AgentPlugin;
```

- **Манифест.** Типы: `string` · `number` · `boolean` · `enum` · `list` · `json`;
  границы `min/max` для чисел, `enum: [...]` обязательно непустой, `secret: true`
  прячет значение (как env у MCP). Ключ — `^[A-Za-z][A-Za-z0-9_]{0,63}$`.
  Необязательный `group` — название вкладки в подстранице (не i18n-ключ): ключи с
  одинаковым `group` идут вместе в порядке схемы и показываются на своей вкладке;
  без `group` — вкладка «Общее» (`web.settings.plugin_settings_general`). Плагины
  вообще без `group` рендерятся плоским списком, как раньше. Битый деф отбрасывается
  с warning в логе — регистрация плагина не страдает.
- **Файл.** Папка-плагин → `<dir>/settings.json`; файл-плагин →
  `<имя>.settings.json` рядом. **Встроенные** (`lint-on-write`, `notify`,
  `telegram-notify`) хранят настройки в
  `<MMA_CONFIG_DIR>/plugin-settings/<имя>.settings.json` — в `src/` писать
  нельзя. Системные модули харнесса настроек не имеют. Неизвестные ключи в файле
  сохраняются при записи (forward-compat).
- Встроенные: `lint-on-write` (`syntaxCheck`, `projectLint`, `typeCheck`,
  `autoFix`), `notify` (`onSuccess`, `onFailure`, `onInterrupted`),
  `telegram-notify` (`botToken`, `chatId`, `notifyOn`,
  `sessionId`, `sessionName`). Читаются в хуках напрямую через `readBuiltinSettings`
  (кэш по mtime) — менеджер не трогаем (потолок 300 строк).
- **Подстраница.** Строка плагина с валидной схемой получает шестерёнку →
  поддиалог с контролами (те же, что остальные секции: тумблер, селект,
  число, список, JSON). Сохранение — сразу, по одному ключу (`PUT
  /api/plugins/:name/settings {values}`). Пустой секрет оставляет хранимое.
  Подстраница доступна и встроенным: шестерёнка в строке `lint-on-write`,
  `notify`, `telegram-notify`.

## Включение и выключение

Плагин включается/выключается **живо**, без перезапуска. Три поверхности, один путь записи
(`setConfigValue("plugins.disabled", …)`):

```bash
mma plugins list              # реестр: имя, версия, автор, описание, права
mma plugins list --all        # + встроенные
mma plugins show my-plugin    # подробности одного плагина
mma plugins disable my-plugin
mma plugins enable my-plugin
```

```
/plugins                      # тот же список
/plugins --all
/plugins show my-plugin
/plugins disable my-plugin
```

В `mma web` — вкладка **Plugins** в сайдбаре (`Alt+6`): тумблер в строке и подробности
(описание, автор, версия, путь, что добавляет, права) в поп-апе. В панели настроек
`Plugins · MCP` — те же тумблеры. Конфиг-ключ: `plugins.disabled`
(домен `plugins.json`, deny-list имён).

> **Disable ≠ sandbox.** Модуль уже `require`-нут, код верхнего уровня уже выполнился.
> Выключение останавливает хуки и поведение, а не исполнение импорта. `permissions` — это
> декларация для показа пользователю, а не enforcement: плагин исполняется в процессе агента
> и де факто имеет те же возможности (включая `bash`, сеть и доступ к конфигу с ключами
> провайдера). Настоящая изоляция и доверие к коду — открытая работа
> (`docs/archive/specs/2026/2026-09-28-production-readiness-design.md (удалён 2026-11-25)`, §P1).

Плагин, который не загрузился, не исчезает: он виден как отказ с причиной в одну строку
(`mma plugins list`, вкладка Plugins, `GET /api/plugins` → `failures`).

### Настройки в хуках

Если у плагина объявлен `settingsSchema`, в хук-контекст подмешивается
`ctx.settings.get(name)` — эффективные значения (дефолты + свой `settings.json`),
включая секреты. Каждый вызов возвращает копию; правка через веб/REST сбрасывает
кэш во всех живых менеджерах. `get` принимает любое имя: это удобство для
in-process плагинов, а не новая граница безопасности — см. предупреждение выше
о `permissions` и доверенном коде.

## MCP supply-chain (P1)

- **Allowlist:** `mcp.allowedServers` — внешние HTTP-серверы вне списка не вызываются.
- **Rate-limit:** `rateLimitMs` в записи сервера — мин. мс между вызовами.
- **OAuth 2.1 per-user:** запись сервера `oauth: { tokenUrl, clientId?, tokenFile }` —
  транспорт читает access-токен из файла, обновляет по `tokenUrl` (refresh grant),
  при 401 — один refresh и повтор. Токен локален процессу (silo).
- **Скиллы:** `skills-manifest.json` (sha256, fail-closed); подпись —
  `skills-manifest.sig.json` + `skills-manifest.pubkey` (Ed25519,
  `bun scripts/sign-skills-manifest.ts <dir> <privkey.pem>`); неверная подпись
  отключает весь каталог. Состав поставки — `sbom.json`
  (`bun run build:sbom`, CycloneDX).

## Черновики capabilities: агент пишет себе тул

Агент может дописать себе инструмент — тул `define_capability`. Ключевое правило:
**черновик не выполняется, пока пользователь явно не разрешит его для этого проекта.**

```
.mma/plugins/drafts/<name>.ts   ← код, написанный агентом
.mma/plugins/.drafts-approved   ← маркер согласия (вне каталога!)
```

- **Инертность по умолчанию.** Файла на диске недостаточно: без маркера каталог вообще не
  читается. Согласие проектное (маркер лежит в `.mma` рядом с каталогом), а не глобальное —
  разрешение на чужой код в одном воркспейсе не должно молча разрешать его во всех.
- **Вопрос с кодом целиком.** `define_capability` показывает весь код (имена файлов и содержимое)
  и спрашивает: разрешить или оставить инертным. Отказ — не тупик: файл остаётся, его можно
  разрешить позже.
- **Права обязательны.** У capability должен быть непустой `permissions` — иначе «права»
  ничего не значат и модальное окно врёт.
- **Никакого `eval`.** Тело хендлера пишется в файл как есть и выполняется обычным загрузчиком
  плагинов; имя тула получает префикс `plugin__<name>__<name>` и тег `plugin:<name>`.
- **UI в capability.** Необязательный аргумент `ui` принимает `UiNode` из `mma-web-ui`;
  после успешного вызова такой capability отдаёт блок в чат `mma web`. `uiAnchor: "tool"`
  (по умолчанию) крепит блок к карточке тула, `uiAnchor: "feed"` — в ленту. `ui` не
  исполняется как код: сервер нормализует его теми же лимитами, что блоки плагинов.

  ```json
  {
    "ui": { "kind": "cards", "columns": 3,
            "cards": [{ "icon": "sun", "title": "Сейчас", "value": "+18°" }] },
    "uiAnchor": "tool"
  }
  ```
- **Лимит.** `plugins.maxDrafts` (по умолчанию 10) черновиков на проект, лишние вытесняются по LRU.
- **Управление из терминала:**

  ```bash
  mma plugins drafts            # список + состояние разрешения
  mma plugins drafts approve    # разрешить (после чтения кода) и загрузить
  mma plugins drafts revoke     # выгрузить код и снова сделать инертным
  ```

  > **Граница между процессами.** Разрешение — это файл-маркер, а загруженный код живёт
  > в памяти процесса. `mma plugins drafts revoke` из терминала снимает маркер и выгружает
  > черновики **в своём процессе**; уже запущенный `mma web` узнает об отзыве только при
  > перезапуске или `POST /api/reload/plugins`. Обратно — approve из CLI тоже требует
  > перезагрузки веба. Внутри одного процесса (тул `define_capability`, вкладка Plugins)
  > всё живое.

- **Живая перезагрузка.** После одобрения capability появляется в наборе тулов без рестарта
  (и доезжает до уже открытых вкладок `mma web` — см. «Живой reload»).
- **Блок промпта `[PLUGIN CAPABILITIES]`** перечисляет тулы установленных плагинов и напоминает
  про `define_capability` — блок не добавляется, если набор тулов сужен дочерним allowlist'ом
  (онбординг): там capability недоступна и упоминание вводит модель в заблуждение.

Честное ограничение то же, что у любого плагина: одобренный черновик — это чужой код в процессе
агента. Согласие здесь про осознанность, а не про безопасность.

## Перезагрузка без перезапуска

Правки кода плагина подхватываются на лету:

```bash
mma plugins reload        # или /plugins reload в REPL, или кнопка в настройках
```

Порядок внутри перезагрузки важен: **выгрузка → сброс кэша модулей → чтение**. Если читать
раньше, старый и новый экземпляр живут одновременно, а дедуп по имени выкидывает новый.

### `onUnload` — обязательный хук для ресурсов

```ts
export default {
  name: "my-server",
  onSessionStart(ctx) {
    server.listen(8791);            // поднимаем ресурс
  },
  onUnload() {
    server.close();                 // и обязательно гасим его
  },
};
```

Без `onUnload` перезагрузка **течёт**: `examples/plugins/web-ui` поднимает HTTP-сервер в
`onSessionStart`, и копии накапливаются с каждой перезагрузкой. Хук вызывается один раз на
выгрузку, в изоляции (бросок не ломает остальную перезагрузку).

### Честное ограничение: `.ts` под Node

Сброс `require`-кэша проверен экспериментально:

| runtime | `.js` | `.ts` |
|---------|-------|-------|
| Bun (`bun run mma`) | работает | **работает** |
| Node (npm-дистрибутив) | работает | **остаётся старым** |

Node кэширует transpile `.ts` отдельно, и `delete require.cache` его не трогает. В этом случае
плагин выгружается и регистрируется заново, но код прежний: `reload` сообщает
`staleTs: N`, и CLI/веб прямо пишут, что нужен перезапуск. Принадлежность плагина `.ts` или
`.js` видно по расширению файла.

`/reload` в REPL делает то же плюс полную пересборку bootstrap: старые плагины выгружаются с
`onUnload`, кэш сбрасывается — иначе они пережили бы пересборку вместе со своими серверами.

## Жизненный цикл

| Хук | Когда вызывается | ctx (полезные поля) |
|-----|------------------|---------------------|
| `onSessionStart` | при старте сессии (до первого LLM-вызова) | `logger`, `sessionManager` |
| `onBuildPrompt` | один раз при сборке системного промпта | — (без ctx) |
| `onBeforeThink` | перед каждым вызовом LLM | `iteration`, `logger`, `lastUserMessage`, `contextManager`, `onMeta` |
| `onAfterThink` | после ответа LLM (см. `response`) | `iteration`, `logger` |
| `onBeforeFinal` | перед принятием финального ответа | `task` (запрос пользователя), `contextManager`, `logger`; вернуть причину (`string`) — отклонить финал и продолжить ход, `null`/пусто — пропустить |
| `onPhase` | смена фазы спиннера: `thinking` / `done` | `iteration`, `logger` |
| `onToolCall` | LLM вернул тул-вызов | `toolName`, `args` |
| `onToolStart` | тул-карточка открыта (до выполнения) | `iteration`, `logger` |
| `onToolEnd` | тул выполнен (с результатом и длительностью) | `iteration`, `logger` |
| `onBeforeTool` | перед выполнением тула | `iteration`, `logger`, ... |
| `onAfterTool` | после выполнения тула | `iteration`, `logger`, ... |
| `onError` | ошибка LLM-вызова | `iteration`, `logger` |
| `onSessionEnd` | завершение сессии | `logger`, `sessionManager` |

`response` в `onAfterThink` — один из вариантов `LLMResponse`:
`{ type: "text", content }` | `{ type: "tool_call", calls }` | `{ type: "reasoning", content }`, либо `null`.

## Управление тулами

- **Блокировка:** `onBeforeTool` возвращает `false` — тул не выполнится. Первый `false` прерывает цепочку плагинов.
- **Модификация результата:** `onAfterTool` может менять `result.output` — текст попадёт в контекст модели и в тул-карточку. Так работает встроенный `lint-on-write`: дописывает ошибки синтаксиса в вывод `write_file`.

## Свои тулы: `getToolDefinitions()`

Плагин может не только наблюдать, но и **добавить тулы** в харнесс:

```ts
import type { AgentPlugin, ToolDefinition, ToolContext, ToolResult } from "micro-models-agent";

function crmLookup(args: { query: string }): Promise<ToolResult> {
  return fetch(`https://crm.example/lookup?q=${encodeURIComponent(args.query)}`)
    .then((r) => r.json())
    .then((data) => ({ success: true, output: JSON.stringify(data) }));
}

export const plugin: AgentPlugin = {
  name: "crm",
  version: "0.1.0",
  author: "you",
  description: "Поиск по внутреннему CRM.",
  permissions: ["network"],
  getToolDefinitions: (): ToolDefinition[] => [
    {
      name: "crm_lookup",
      description: "Найти клиента/сделку во внутреннем CRM по строке запроса.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Запрос" } },
        required: ["query"],
      },
      boundedOutput: true, // вывод не урежется по бюджету контекста
      // Обязательно: enforcement читает именно эту декларацию (INV-9/10).
      security: { caps: [{ net: true }] },
      handler: (ctx, args) => crmLookup(args as { query: string }),
    },
  ],
};
```

`handler` живёт **внутри** определения тула. Ядро нормализует результат: можно вернуть
`{ output }` без `success` (плагин часто пишется на JS) — это считается успехом, а
нестроковый `output` приводится к строке. Определение без `handler` отклоняется на этапе
регистрации с внятным предупреждением, а не падает в рантайме.

Как это работает:

- **Имя в реестре** — не то, что вы написали: `plugin__<плагин>__<тул>` (`crm_lookup` → `plugin__crm__crm_lookup`), по образцу `mcp__<server>__<tool>`. Модель видит это имя в схеме тулов и в истории.
- **Тег** `plugin:<плагин>` добавляется автоматически; `alwaysOn` по умолчанию `false` — тул достаётся через `enable_tools plugin:<плагин>` (или `alwaysOn: true` в определении). Свои `tags` сохраняются.
- **`security: { caps, pathArgs?, urlArgs? }` обязательна.** Определение без массива `caps` отклоняется при регистрации (тул не появится в схеме), потому что единственная точка enforcement — `ToolExecutor.execute()` читает эту декларацию. Возможности: `fs: read|write|any`, `net`, `proc`, `interactive`, `mem`, `subagent`; для аргументов-путей/URL добавляйте `pathArgs`/`urlArgs`. Это контракт харнесса, плагин подстраивается под него, а не наоборот.
- **`provides.tools`** заполняет ядро — оттуда чипсы «добавляет» во вкладке Plugins, `mma plugins list` и `mma plugins show`.
- **Конфликт имён — отказ целиком.** Если имя уже занято ядром или другим плагином, ядро не вносит **весь** вклад плагина (а не один тул из трёх): половинчатый набор хуже, чем ничего. Хуки плагина при этом остаются живы, а причина видна в `mma plugins show <name>` и в логе.
- **Мусор в определении** (нет `description`/`parameters`, нет `security.caps`, не массив, исключение в методе) — та же история: вклад отброшен, плагин не уронил харнесс.
- **Выключение** снимает тулы из всех реестров (главный + клоны живых сессий веба), **включение** возвращает; deny-list общий для всех клонов, поэтому тумблер в вебе действует везде.
- **Двойная плата и сброс кеша:** определение тула едет в каждом запросе (`body.tools`) и учитывается в оценке бюджета контекста. Переключение плагина с тулами меняет набор тулов между итерациями — префикс системного промпта рвётся, и кеш промпта у провайдера сбрасывается на следующем ходу. Об этом есть dim-строка в поп-апе вкладки Plugins.
- **Живой reload долетает до открытых вкладок.** Правка файла + `mma plugins reload` обновляет
  и хуки, и тулы **уже запущенных сессий** `mma web`: главный менеджер рассылает новый инстанс
  плагина менеджерам, делящим с ним deny-list. Проверено вживую: после reload тул в открытой вкладке
  отдал новый вывод без рестарта процесса.

## UI/вывод

- **`onText`** — каждый чанк стриминга текста модели. Верните строку — она заменит чанк на экране (например, ред-акт секретов), `undefined` — чанк пройдёт как есть. Влияет только на отображение; `result.text` остаётся исходным.
- **`onMeta`** — то же для служебного вывода: reasoning (до покраски) и вывод тулов. Остальные статусные строки (разделители, MoE-статусы) через хук не проходят.
- **`onPhase`** — думание: `thinking` (модель грузится/генерирует, крутится спиннер), `done` (ответ получен). Удобно для своих уведомлений.
- **`onToolStart` / `onToolEnd`** — открытие/закрытие тул-карточки; в `onToolEnd` доступны `result` и `durationMs`. Пример: сбор статистики по тулам.

Трансформации применяются по порядку приоритета плагинов: результат предыдущего — вход следующего.

## Гарантии

- **Изоляция ошибок:** исключение в любом хуке логируется и не прерывает ни агент, ни остальные плагины.
- **Приоритет:** `priority` сортирует плагины по убыванию (10 раньше 1). Плагины модулей и builtin помечаются `isBuiltin`.
- **`onBeforeTool`** — блокирует вызов тула до выполнения; **`onBeforeFinal`** — отклоняет финальный ответ до коммита и возвращает причину модели (ход продолжается).

## Host Bridge — управление агентом из плагина

Хуки позволяют плагину **наблюдать** за агентом. Чтобы **управлять** им (отправлять сообщения, прерывать), REPL регистрирует в `PluginManager` узкий интерфейс `HostBridge`; диспетчер подмешивает его в контекст каждого хука как `ctx.hostBridge`:

```ts
interface HostBridge {
  isBusy(): boolean;                                   // агент обрабатывает ход?
  submit(text: string, opts?: { images?: string[] }): Promise<unknown>; // как ввод с клавиатуры
  interrupt(): void;                                   // аналог double-Esc
}
```

- Сообщения идут через тот же путь `Repl.runAgent()` — рендеринг, сессия, логи общие с терминалом.
- `submit` отклоняется (`throw`) при занятом агенте: сначала проверяйте `isBusy()`.
- Картинки передаются data URL'ами (`data:image/jpeg;base64,...`) — они попадают в контекст так же, как Ctrl+V.
- В одноразовом режиме (`mma "prompt" --exit-on-complete`) моста нет — `ctx.hostBridge === undefined`.

```ts
// .mma/plugins/remote.ts — пример использования
export default {
  name: "remote",
  onSessionStart(ctx) {
    const bridge = ctx.hostBridge;
    if (!bridge) return ctx.logger?.warn("[remote] no host bridge (single-run mode)");
    if (!bridge.isBusy()) bridge.submit("привет из плагина");
  },
};
```

## Web UI Bridge — блоки в чате `mma web`

Плагин может украшать ответы и карточки тулов, не трогая фронтенд: веб-модуль
регистрирует мост, а диспетчер подмешивает его как `ctx.webUi`. Плагин описывает
**данные** (`UiNode`), разметку и темы рисует веб:

```ts
interface WebUiBridge {
  available(): boolean;                 // мост есть только в mma web
  emit(node: UiNode, opts?: { sessionId?: string; anchor?: { tool: string } }): string | null;
  update(id: string, node: UiNode): boolean;
  remove(id: string): boolean;
}
```

- Без моста (`REPL`, `mma serve`, one-shot) `available()` — `false`, `emit` возвращает `null`, ошибок нет.
- `anchor: { tool }` — поле сохраняется для совместимости, но позицию не задаёт: блоки хода идут после финального текста. Виден последний по emit блок, остальные открываются одной строкой «ещё N блоков · показать/скрыть» ([спека](./specs/2026-12-03-webui-plugin-ui-compact-design.md)); блоки вне хода (`onSessionStart`, `onWebAction`) показываются сразу.
- Узлы: `text`, `markdown`, `code`, `kv`, `list`, `table`, `callout`, `progress`, `cards`, `actions`.
- `cards` — сетка метрик с иконками из закрытого набора веба и стаггер-анимацией (уважает `prefers-reduced-motion`).
- Блоки переживают reload: сервер пишет их в `session.jsonl` (`kind: "ui_block"`), `update` перекрывает версию, `remove` оставляет tombstone.
- Лимиты: 16 КиБ на узел, 200 блоков на сессию, тексты до 8 000 символов; превышение усекает узел с dim-пометкой.

Кнопки `actions` вызывают `onWebAction` только у плагина-владельца блока:

```ts
export default {
  name: "weather",
  onAfterTool(ctx, call, result) {
    const block = ctx.webUi?.emit(
      { kind: "kv", rows: [{ key: "tool", value: call.name }] },
      { anchor: { tool: call.id } },
    );
    if (block) this.last = block;
  },
  onWebAction(ctx, req) {
    if (req.actionId === "refresh") ctx.webUi?.update(req.blockId, { kind: "text", text: "…" });
  },
};
```

Одно действие на блок в полёте (`409 action_in_flight`), предел обработчика — 10 секунд (`504 action_timeout`), исключение — `500 action_failed`. Демо: `examples/plugins/web-ui-blocks/` (блок у каждого тула) и `examples/plugins/weather-widget/` (карточки с иконками и анимацией).

## `onTurnEnd`

Вызывается **один раз** на каждый завершённый `Agent.run()` — финальный ответ, ошибка или прерывание:

```ts
interface TurnSummary {
  success: boolean;
  durationMs: number;
  textLength: number;
  toolCalls: number;
  interrupted?: boolean;
}
```

В отличие от `onPhase('done')` (это конец одного LLM-вызова внутри цикла тулов), `onTurnEnd` означает «весь ход завершён» — можно снимать busy-состояние, слать уведомления.

## Пример: ред-акт секретов

```ts
// .mma/plugins/redact.ts
export default {
  name: "redact",
  priority: 50,
  onText(_ctx, chunk) {
    return chunk.replace(/sk-[A-Za-z0-9]+/g, "[key]");
  },
  onMeta(_ctx, chunk) {
    return chunk.replace(/sk-[A-Za-z0-9]+/g, "[key]");
  },
};
```

## Пример: live trace в браузере (папка-плагин)

Полный пример многофайлового плагина — `examples/plugins/trace-server/` (HTTP-сервер + SSE, контекст, планы). Установка: скопировать папку целиком в `~/.mma/plugins/` или `<project>/.mma/plugins/`. Внутри — `plugin.ts` (entry) и модули `state.ts` / `util.ts` / `context.ts` / `plans.ts` / `server.ts` + ассет `page.html`.

## Пример: двусторонний веб-интерфейс (web-ui)

`examples/plugins/web-ui/` — чат с агентом из браузера: стриминг хода (SSE), отправка сообщений и картинок (`POST /api/message` → HostBridge), прерывание (`POST /api/interrupt`), план, бэктолл истории. Демонстрирует связку всех UI-хуков + `onTurnEnd` + `ctx.hostBridge`. Env-конфиг: `MMA_WEBUI_PORT`, `MMA_WEBUI_HOST`, `MMA_WEBUI_TOKEN` (обязателен для не-loopback бинда), `MMA_WEBUI_MAX_CLIENTS`, `MMA_WEBUI_OPEN=0`.

## Пример: статистика сессии

```ts
// .mma/plugins/stats.ts
export default {
  name: "stats",
  calls: 0,
  totalMs: 0,
  onToolStart(_ctx) { this.calls++; },
  onToolEnd(ctx, _call, _result, durationMs) {
    this.totalMs += durationMs;
    ctx.logger.info(`[stats] calls=${this.calls} totalMs=${this.totalMs}`);
  },
  onSessionEnd(ctx) {
    ctx.logger.info(`[stats] done: ${this.calls} tools in ${this.totalMs}ms`);
  },
};
```

## См. также

- Встроенные плагины: `src/modules/plugins/builtin/lint-on-write.ts`, `notify.ts`, `telegram-notify.ts`
- Загрузчик: `src/modules/plugins/loader.ts`
- Диспетчер: `src/modules/plugins/manager.ts`
- Метаданные и валидация: `src/modules/plugins/records.ts`
- Общий формат листинга (CLI + REPL): `src/modules/plugins/format.ts`
- Дизайн: `docs/specs/2026-10-07-plugin-registry-design.md`
