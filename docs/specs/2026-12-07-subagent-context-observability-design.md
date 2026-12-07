# Наблюдаемость контекста субагента (design)

**Дата:** 2026-12-07 · **Задача PFT:** `KPN48W` (W5) · **Статус:** принято
**Источник:** ветка `feat/subagent-context-state` (2026-10-26, 4 уникальных коммита), адаптировано под текущий `dev`.

## Проблема

Прогон субагента виден на поверхностях (вид прогона, строка в ленте, сетка маскотов,
терминал), но его **собственное** заполнение контекста — нет. `usage.totalTokens` —
сумма токенов LLM-вызовов (счётчик расходов), а не занятое окно. По ходу прогона
контекст не передаётся, поэтому нельзя увидеть, что ребёнок близок к переполнению.

Родитель видит только `ctx +N` — дельту **своего** контекста (`ToolEvent.ctxDelta`);
это другая величина. Оплаченный долг `subagent-run-invisible-in-session-log`
(37733b02b) явно исключил контекст из своего скоупа и сослался на эту спеку —
значит остаток не был оплачен.

## Контракт

`src/tools/subagent-runs.ts`:

```ts
export interface SubagentContextState {
  used: number;
  limit: number;
  compactionCount?: number;
}

export interface SubagentRunContext extends SubagentContextState {
  kind: "context";
  runId: string;
  at: number;
}
```

`SubagentRunEvent` дополнен `SubagentRunContext`; `SubagentRunEnd.context?` несёт
финальное значение. `used` = `ContextManager.getEstimatedTokens()`, `limit` =
`ContextManager.getSnapshot().budget.history` — тот же смысл, что у
`contextUsed/contextLimit` главного чата.

`ToolResult.context` (`src/tools/types.ts`) и `ToolEvent.context` (`src/core/types.ts`)
— абсолютное значение ребёнка, отдельно от родительской дельты.

## Источник и частота

Наблюдатель (`src/tools/subagent-observer.ts`) получает `contextSource` — структурное
подмножество `ContextManager` (`getSnapshot()`). Пробер вызывается на редких событиях
`onTool`, `onMeta`, `onPhase`; на `onChunk` не пробим (чанков сотни в секунду).
Троттлинг: не чаще `CONTEXT_EMIT_MS = 500` мс и только при изменении `used`.
`finish()` всегда кладёт текущее состояние в `end.context`. Пробер fail-open:
нет источника или исключение → событий нет, результат прогона не меняется.

Фабрика `startSubagentRun(ctx, contextSource, info)` создаёт наблюдателя и шлёт
`start` — `subagent-run.ts` (на лимите 300 строк) не растёт.

## Хранение и поверхности

`src/runtime/subagent-runs.ts`: `case "context"` обновляет `run.context` и пушит
событие; `SubagentRunSnapshot.context?` (`src/runtime/subagent-run-caps.ts`) отдаёт
значение в REST/SSE. Кап событий действует как для остальных kind.

| Поверхность | Что видно |
|---|---|
| Шапка вида (`feed/subagent-view.ts`) | чип `ctx 12.4K / 32K · 39%`, тултип «осталось 19.6K»; нет данных → скрыт |
| Строка в ленте (`feed/subagent-row-context.ts`) | дим-суффикс `ctx 39%` перед статусом |
| Сетка маскотов (`feed/subagent-grid.ts`) | `title` = задача · `ctx 39%`, кольцо через CSS `--ctx` |
| Терминал (`ui/renderer-format.ts`) | `subctx 12.4K/32K` в футере тула |

Клиент мержит событие в `meta.context` (`feed/subagent-buffer.ts`), поэтому шапка,
строка и сетка читают одно поле; REST-снапшот даёт то же после reload. Путь терминала:
`ToolResult.context` → `ToolEvent.context` (`tool-batch-calls.ts`) → `renderer.toolEnd`
(`main-oneshot.ts`, `repl-run.ts`).

## i18n

Четыре симметричных ключа в `src/i18n/en.json` и `ru.json`: `web.subagent.context`,
`web.subagent.context_pct`, `web.subagent.context_left`, `web.subagent.context_row`.
Терминал переиспользует метку `subctx` без перевода.

## Тесты

1. `tests/tools/subagent-context-state.test.ts` — эмиссия, троттлинг, `end.context`, fail-open.
2. `tests/runtime/subagent-context-store.test.ts` — контекст в снимке и событиях, `end.context`.
3. `tests/webui-subagent-context-dom.test.ts` — чип, суффикс строки, тултип сетки.
4. `tests/ui/renderer.test.ts` — футер с абсолютным контекстом и без него.

## Вне скоупа

- `subagent_list` и JSON-ответ `mma serve` (контракт сервиса не трогаем).
- Replay контекстных событий из `session.jsonl`: события прогона живут в памяти,
  как и остальные (`text`, `tool_*`, `phase`); формат журнала не меняется.
- Дубль `a2b5bc62` (system-prompt-line-length) и ханк `.arch-allowlist.json` из
  старой ветки — не переносим: оба уже замещены в `dev`.
