# Агентское редактирование контекста: тул `context` за экспери­ментальным флагом

**Дата:** 2026-12-10 · **Статус:** target · **Ветка:** `feat/context-editing`
**Задача:** PFT `45CE1B` · **Связанные инварианты:** INV-9/10 (enforcement), INV-13 (наблюдаемость), INV-15 (fail-open с причиной).

## 1. Проблема

Контекст сейчас редактирует только харнесс: пороговая компакция (`src/core/agent/compaction.ts`),
выброс старых tool-результатов и перезапрос директив. Модель может лишь косвенно влиять на это
(план, директивы, порядок чтения). Нужен эксперимент, в котором агент **сам** решает, что в
контексте лишнее, и может это уплотнить, пометить или убрать.

Эксперимент должен быть: одним тулом, одним флагом, по умолчанию выключенным, с явной пометкой
«экспериментально» и без дополнительных настроек. Включение/выключение не должно требовать
перезапуска и не должно ослаблять allowlist.

Основание — внешние результаты, а не гипотеза:

- Anthropic context editing (сен 2025): автоматическое вычищение устаревших tool_use/tool_result
  пар — +29% на агентном поиске, −84% токенов на 100-ходовом сценарии.
- ACE (ICLR 2026): **монолитное переписывание контекста схлопывает его** (18 282 → 122 токена,
  accuracy 66.7 → 57.1); работают только инкрементальные дельта-апдейты.
- Claude Code: `/compact <focus>`, `/context`, защита от thrashing при авто-компакции.
- Letta memory blocks: именованные блоки с описанием и лимитом, которые правит агент.

## 2. Что уже есть (опоры)

| Механизм | Что готово | Файл |
|---|---|---|
| Дирижируемая компакция | `compact`, `compactAdaptive`, `getOldTurnsText`, режим сводки `llm` | `src/core/context/manager.ts`, `manager-compaction*.ts` |
| Выброс tool-результатов | `pruneStaleToolResults(toolResultKeep, protectLast)` | `manager.ts:201` |
| Блокнот | `standingDirectives: Map<id, text>` + `reassertStandingDirectives` после компакции | `manager.ts:155`, `standing-directives.ts` |
| Аудит | `SessionLogger`, `appendLog`, `DiagnosticEvent` | `src/core/session-logger.ts`, `src/modules/session/log-types.ts` |
| Контракт провайдера | `repairToolCallPairing` перед отправкой | `src/core/agent/tool-pairing.ts` |
| Живой контекст у тула | `ToolContext.contextManager` | `src/tools/types.ts:95` |

Не хватает трёх вещей: (а) флага и гейта видимости, (б) мутирующего API менеджера (drop/restore/pin),
(в) события `context_edit` в `session.jsonl`.

## 3. Контракт

### 3.1 Флаг

```
experimental.contextEditing: boolean   // default false
```

- Ключ объявляется в `src/config/registry-extra.ts` (`valueType: "bool"`, `effects: []`),
  значение — в `DEFAULTS` (`src/config/defaults.ts`): `experimental: { contextEditing: false }`.
- Тип: `AppConfig.experimental?: { contextEditing?: boolean }` (`src/config/types.ts`).
- Других ключей у эксперимента нет. Пороги `keep`/`protect` — константы тула, не конфиг.

### 3.2 Видимость

Гейт — `ToolExecutor.selectForLLM` (`src/tools/executor.ts:245`), рядом с существующим
`filterToolsWithOverrides`:

1. strict allowlist (`allowedToolNames`) применяется **первым** и остаётся жёстким:
   флаг не добавляет `context` в чужой allowlist;
2. при `experimental.contextEditing === true` имя `context` добавляется в видимый набор
   независимо от тегов;
3. при `false` — вырезается даже при `toolOverrides.enabled`.

Тул не `alwaysOn` и не имеет тега, который подхватывают наборы экспертов/сабагентов: в дочерние
контексты он не протекает.

Флаг читается на каждой итерации (`getToolDefinitions` вызывается в `runIterationPrologue`),
поэтому включение через web/CLI действует со следующего хода без перезапуска.

### 3.4 Выключение не оставляет следов

При `contextEditing === false`:

- тула нет в схеме LLM и нет в «LOCKED CATALOG»/счётчиках промпта (`catalogPool` вырезает
  экспериментальные имена до расчёта);
- вызов по имени отклоняется в единственной точке enforcement (`earlyToolRejection`) — даже если
  имя пришло из устаревшей схемы или `toolOverrides.enabled`;
- блок `## Playbook` не инжектится, даже если файл остался с прошлого включения;
- директивы `board:*` и `context_focus` вычищаются в `runIterationPrologue` — блокнот и фокус
  прошлого включения не переживают выключение и не reassert-ятся после компакции;
- субагент дополнительно получает hard-off (`experimentalToolsEnabled = false`).

Файл `.mma/playbook.json` на диске остаётся: это данные, а не поведение; при повторном включении
он снова станет виден.

### 3.3 Тул

`src/tools/context.ts` → `contextTool`, регистрация в `registerAllTools`.

```ts
{
  name: "context",
  description: "[EXPERIMENTAL] Inspect and edit your own context window: ...",
  tags: ["experimental"],
  boundedOutput: true,
  parallelizable: false,          // мутирует общее состояние
  security: { caps: [] },
}
```

Параметры:

| Поле | Тип | Для операций |
|---|---|---|
| `op` | enum: `stats`, `compact`, `forget_tools`, `note`, `playbook`, `drop`, `pin`, `expand` | все |
| `focus` | string ≤ 400 | `compact` |
| `keep` | int 1..20 | `forget_tools` |
| `block` | enum: `task`, `findings`, `decisions`, `dead_ends`, `open_questions` | `note` |
| `noteOp` | enum: `replace`, `append`, `delete` | `note` |
| `text` | string | `note`, `playbook` |
| `playbookOp` | enum: `add`, `update`, `delete`, `list` | `playbook` |
| `id` | string | `playbook` |
| `section` | enum: `build`, `test`, `api`, `cli`, `web`, `docs`, `other` | `playbook` |
| `counter` | enum: `helpful`, `harmful` | `playbook` |
| `fromSeq` | int | `drop`, `pin` |
| `toSeq` | int | `drop`, `pin` |
| `conclusion` | string 1..300 | `drop` |
| `on` | bool, default true | `pin` |
| `handle` | string | `expand` |

Неизвестная `op` → `success: false` со списком допустимых; ничего не меняется.

## 4. Семантика операций

### 4.1 `stats` (read-only)

Возвращает текст + `data`:

```
context 18.4k / 40k (46%)  quality 0.72  compactions 1  since 12
system 2.1k · tools 6.0k · history 10.3k · free 21.6k
board 820 chars · playbook 34 items · dropped 0
next compaction: at 30k (threshold 0.75)
```

`data: { total, budget, breakdown, quality, compactionCount, iterationsSinceCompaction,
needsCompaction, board, playbook, dropped }`. Токены — из `getEstimatedTokens()` (единственный
вход порогов, `getContextTokens()` не дублируется).

### 4.2 `compact`

Синхронный `compactAdaptive({ keepLastN: keep, minReduction })` под `CompactionProgressTracker`
(детерминированные стадии: summarize → prune-tools → aggressive → hard-drop). `focus`, если задан,
не участвует в детерминированной сводке: он сохраняется директивой `context_focus` и применяется
следующей автоматической LLM-компакцией.

Для этого в `summarizeOldTurns` (`src/core/context/compaction-llm-summary.ts`) добавляется
необязательный `focus?: string`: строка `Prioritize: <focus>` в промпт сводки, а `focus` входит
в ключ кэша (иначе разные фокусы получат одну сводку). Директиву читает `CompactionService`
при сборке `llmSummary`. Результат тула честно пишет:
`compacted to N tokens; focus saved for next LLM summary`.

Возвращает `data: { before, after, stage, focusSaved }`.

### 4.3 `forget_tools`

`pruneStaleToolResults(keep, PROTECT_LAST)`; по умолчанию `keep = contextBudget.toolResultKeep`.
Возвращает `{ dropped, before, after }` и строку `dropped N tool results (~X tokens), kept last K`.
Обратимость — повторный вызов тула, который произвёл вывод; отдельного handle нет.

### 4.4 `note`

Блокнот в `standingDirectives`:

| block | лимит, символов |
|---|---|
| `task` | 400 |
| `findings` | 1200 |
| `decisions` | 600 |
| `dead_ends` | 500 |
| `open_questions` | 500 |

`replace` перезаписывает блок, `append` добавляет с `\n` (с усечением по лимиту и явной пометкой
`…[truncated]`), `delete` вызывает `clearStandingDirective`. Выход тула — снимок всего блокнота.
После компакции `reassertStandingDirectives` возвращает блоки в контекст; до компакции модель
видит их в выводе тула.

### 4.5 `playbook`

Персистентность — `.mma/playbook.json` рядом с `contextBudget.notesPath` (каталог, не файл):

```ts
interface PlaybookItem {
  id: string;          // p<n>, монотонный
  section: "build" | "test" | "api" | "cli" | "web" | "docs" | "other";
  text: string;        // ≤ 240 символов
  helpful: number;
  harmful: number;
  evidence?: string;   // "session:<id> iter:<n>" — необязательная ссылка
  createdAt: string;
}
```

- `add` — дедуп по нормализованному тексту (trim + collapse spaces + lowercase); дубль
  инкрементит `helpful` вместо создания записи;
- `update` — `counter` меняет счётчик, `text` переписывает содержимое;
- `delete` — по `id`;
- `list` — топ по `helpful - harmful`, затем по `updatedAt`.

Лимиты: 200 записей, 12 000 символов файла, 6 000 символов инъекции. Инъекция — блок
`## Playbook` в системный промпт (`PromptBuilder.addBlock`: `source: "core"`,
`label: "playbook"`, `priority: "normal"`, `essential: false`, `estimatedTokens` по содержимому),
пересобирается каждый ход. Ошибка чтения/записи — fail-open: пустой playbook +
`context_degraded` с причиной (INV-15).

### 4.6 `drop`

Убирает диапазон сообщений и ставит на его место одно сообщение-заглушку:

```
[Compacted range seq 22..51 — <conclusion>]
```

Мутирующий API менеджера (`manager-edit.ts`, доступ через `ContextManager.editing`):

```ts
class ContextEditing {
  drop(fromSeq, toSeq, opts: { conclusion; protectTail; activeCallId? }): DropResult;
  restore(handle: string): number;
  pin(fromSeq, toSeq): number;
  unpin(fromSeq, toSeq): number;
  get droppedCount(): number;
  get pinnedCount(): number;
  get turnStartSeq(): number;
}
```

Граница «задачи хода» (`turnStartSeq`) хранится в `MessageBookkeeping.beginTurn` — менеджер
остаётся в пределах потолка файла (правило 6).

Выброшенное хранится в `ContextState.dropped: Map<handle, { messages, tokens, range }>`
(лимит 8 handle / 50k токенов, FIFO). Сообщения не копируются в `session.jsonl`.

### 4.7 `pin` / `expand`

`pin` помечает seq-диапазон в `ContextState.pinnedSeqs`; `drop` его пропускает, а токены
закреплённые сообщения всё равно занимают. `expand` по handle возвращает сообщения на место
заглушки (seq сохраняются — реестр `MessageBook` использует WeakMap и не переиспользует номера).

`pin` защищает **только от самого агента** (`drop`). Автоматическая компакция остаётся
прерогативой харнесса: `computeCutoff`, `pruneStaleToolResults` и `hardDropOldest` её политику не
меняют — иначе эксперимент мог бы отключить штатное сжатие и уронить ход.

## 5. Гардрейлы (константы, не настройки)

- Неудаляемы: system-сообщение, первое user-сообщение текущего хода, последние `KEEP_LAST_N`
  сообщений и весь хвост от assistant-сообщения, содержащего `tool_calls` с текущим
  `ctx.activeCallId`.
- `drop` ≤ 40% истории за вызов; `conclusion` обязателен и непуст.
- Две операции подряд с сокращением < 2% → мутирующие операции (`compact`, `forget_tools`, `drop`)
  отключаются до конца хода (`ContextState.contextEditDisabledAt`); `stats`, `note`, `pin`, `playbook`
  остаются. Событие `context_degraded` пишется с причиной (INV-15). На новом ходе (`beginTurn`)
  ограничение снимается само.
- `repairToolCallPairing` остаётся последней линией перед провайдером.
- Заглушка `drop` не проходит через `addMessage`, поэтому не перетирает `lastUserTask`/`sessionMission`.

## 6. Наблюдаемость

В `SessionLogEntry["type"]` добавляется `"context_edit"`; seam в `ToolContext`:

```ts
sessionLog?: {
  plan(...): void;
  directive(...): void;
  contextEdit?(event: string, detail: string, iteration?: number): void; // новый
}
```

Запись на каждую успешную операцию:

```json
{ "type": "context_edit", "module": "core",
  "detail": "op=forget_tools dropped=10 before=41200 after=22800 reason=stale-reads",
  "experimental": true }
```

Сырое содержимое сообщений в событие не пишется — только количества, seq-диапазоны, причина.
Веб-лента показывает событие как обычный `tool_result` с `display`-строкой из тула.

## 7. Пометка «экспериментально»

- Префикс `[EXPERIMENTAL]` в описании тула (модель видит его в схеме).
- Секция `Experimental` в `PANEL_SECTIONS` (`controls.ts`) + подпись «экспериментальная функция,
  поведение не гарантировано» (ключ в `app-i18n.ts`, оба языка).
- `experimental: true` в каждом событии `context_edit`.

## 8. Смежные модули

- **Allowlist/enforcement** — не меняется: путь исполнения прежний, тул без caps.
- **Компакция** — `compact` идёт через `compactAdaptive`; `pinnedSeqs` учитывается в
  `computeCutoff`.
- **Промпт** — только блок playbook; порядок и приоритеты блоков не меняются.
- **Сессии** — `context_edit` в `session.jsonl`; реплей (`tests/replay`) не ломается, потому что
  события аддитивны.
- **Веб** — секция настроек и `display` тула; SSE-событий не добавляется.

## 9. Инварианты и гейты

| Инвариант | Проверка |
|---|---|
| Флаг off ⇒ `context` отсутствует в схеме LLM | `tests/arch/experimental-tool-gate.test.ts` |
| Флаг on не ослабляет strict allowlist | там же |
| `context` не `alwaysOn`, не виден сабагентам | там же |
| Ключ конфига имеет дефолт | `tests/arch/default-single-source.test.ts` |
| `drop` не трогает хвост и не превышает 40% | `tests/core/context/manager-edit.test.ts` |
| `expand` возвращает те же объекты, seq/taint целы | там же |
| Ошибка playbook не роняет ход, оставляет `context_degraded` | `tests/tools/context-tool.test.ts` |
| Описание тула начинается с `[EXPERIMENTAL]` | `tests/tools/context-tool.test.ts` |
| Тексты веб-панели в двух языках | `tests/webui-i18n.test.ts` |

Целевые тесты задачи: `bun test tests/tools/context-tool.test.ts tests/core/context/manager-edit.test.ts tests/arch/experimental-tool-gate.test.ts`.
Перед слиянием — `bun run quality`.

## 10. Волны

1. **Плумбинг:** флаг + гейт видимости + `stats`. Ничего не мутирует, проверяет, что включение
   работает без перезапуска и не течёт в сабагентов.
2. **Редактирование на готовых API:** `compact`, `forget_tools`, `note`.
3. **Playbook:** файл, дедуп, инъекция в промпт, fail-open.
4. **Мутирующий API:** `drop`, `pin`, `expand` + гардрейлы.

Каждая волна заканчивается зелёными целевыми тестами и откатывается отдельно.

## 11. Вне скоупа

- Автоматическая подсказка модели «используй `context`» в системном промпте: поведение должно быть
  измерено без внешнего давления.
- Эмбеддинги и семантический дедуп playbook (нет зависимости; дедуп по тексту).
- Удаление файла playbook при выключении флага: данные переживают выключение, тул просто не виден.
- Межсессионный перенос блокнота: `note` живёт в рамках сессии, `playbook` — нет.
