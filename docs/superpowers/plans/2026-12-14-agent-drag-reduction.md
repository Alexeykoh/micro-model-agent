# Agent Drag Reduction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Убрать лишние LLM-раунды и ложные «застрял»-директивы, из-за которых один обзор задач занимает 48 запросов и 1.57 млн prompt-токенов вместо ~15 запросов.

**Architecture:** Пять независимых волн, каждая зелёная и откатываемая отдельно: (1) narration-gate засчитывает narration из предыдущего assistant-сообщения того же хода; (2) execution-плагин понимает read-only ход и не переносит стрик через границу хода; (3) subagent health отличает API-only работу от «ничего не сделал»; (4) внешний плагин press-f-tasks отдаёт модели компактный список задач; (5) bash при промоушене в фон выдаёт тег `shell`, а plan-nudge не считает фоновый сервер мутацией файлов.

**Tech Stack:** Bun + TypeScript, `bun test` (vitest-совместимый), Biome, press-f-tasks как внешний плагин в `~/.mma/plugins`.

**Анализ и доказательства:** [`2026-12-14-agent-drag-root-cause.md`](../../analysis/2026-12-14-agent-drag-root-cause.md).

**Baseline для сравнения (сессия `ses_mxmturcq`):** 48 LLM-запросов, 1 569 852 prompt-токенов, 11 narration-отказов, 13 `tasks.list`, 3 одинаковых `npm run test`, 1 ложный отказ сабагента. Цель после всех волн: **≤20 запросов, ≤600K prompt-токенов, 0 narration-отказов, 1–2 `tasks.list`**.

---

## Файловая карта

| Волна | Файлы | Ответственность |
| --- | --- | --- |
| 0 | `docs/specs/*`, `docs/specs/README.md` | зафиксировать новый контракт до кода |
| 1 | `src/core/agent/narration-gate.ts`, `loop-llm.ts`, `constants.ts`, `system-prompt-render.ts` | решить, когда silent batch допустим |
| 2 | `src/modules/execution/read-only-request.ts` (new), `plugin-state.ts`, `plugin-think.ts`, `stuck-tracker.ts`, `i18n/*.json` | read-only режим и сброс стрика на границе хода |
| 3 | `src/tools/subagent-health.ts`, `src/i18n/*.json` | критерий успеха сабагента |
| 4 | `~/.mma/plugins/press-f-tasks/{api,plugin,ui}.ts` + тесты рядом | формат `tasks.list` для модели |
| 5 | `src/tools/bash-process.ts`, `src/modules/execution/plugin-plan.ts`, `src/i18n/*.json` | process_* после фона + plan-nudge |
| 6 | — | замер до/после и живой прогон |

---

## Task 0: Спека (до кода)

**Files:**
- Create: `docs/specs/2026-12-14-subagent-health-and-task-list-design.md`
- Modify: `docs/specs/2026-12-05-tool-narration-gate-design.md` (добавить раздел «2026-12-14 calibration»)
- Modify: `docs/specs/2026-11-08-read-only-streak-guard-design.md` (добавить раздел «2026-12-14 calibration»)
- Modify: `docs/specs/README.md` (строка про новый spec)

- [ ] **Step 1: Написать новый spec**

Содержание `docs/specs/2026-12-14-subagent-health-and-task-list-design.md`:

```markdown
# Subagent health и формат tasks.list

Дата: 2026-12-14 · Ветка: `fix/agent-drag-reduction`

## Проблема
- `emptyRunFailure` считает успешный API-only прогон сабагента провалом:
  «не прочитал ни одного файла» при `toolsOk=3`.
- `tasks.list` отдаёт модели 1–2 полных JSON-объекта и убывающий `total`;
  модель делает 13 вызовов на 9 задач.

## Контракт
1. Сабагент успешен, если `filesRead > 0` **или** `filesWritten > 0`, **или**
   задача не требует файловых доказательств и `toolsOk > 0`.
2. Задача требует файловых доказательств, только если в её тексте есть путь
   или слово `файл|file|readme|repo|репозитор|проект|project|код|codebase|src|test|директор|папк`.
3. Прогон без единого успешного тула остаётся провалом (`tool.subagent_no_work`).
4. `tasks.list` отдаёт модели компактные строки `shortId · статус · title` для
   всех задач страницы; полный JSON задачи — только через `tasks.get`.
5. `total` в page-descriptor — абсолютный размер коллекции; `nextSkip` —
   абсолютный offset следующей страницы.

## Гварды
- `tests/tools/subagent-health.test.ts`, `tests/tools/subagent-empty-run.test.ts`.
- `~/.mma/plugins/press-f-tasks/api.test.ts`, `plugin.test.ts`, `ui.test.ts`
  (внешний плагин, тесты рядом с кодом).
```

- [ ] **Step 2: Дописать калибровки в два старых spec**

В `2026-12-05-tool-narration-gate-design.md` добавить:

```markdown
## 2026-12-14 calibration

- Narration из предыдущего assistant-сообщения того же хода засчитывается:
  гейт срабатывает только на первый пакет «с холода», не на второй пакет
  уже озвученного шага.
- `NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES` имеет один источник —
  `src/core/agent/constants.ts`; `system-prompt-render.ts` реэкспортирует его.
- Текст промпта: `before the FIRST tool batch in a turn write ONE short line`;
  следом — последствие `A silent first batch is returned unexecuted` и
  `silent batches <=3`.
```

В `2026-11-08-read-only-streak-guard-design.md` добавить:

```markdown
## 2026-12-14 calibration

- Ход, классифицированный как read-only (`isReadOnlyRequest`), не получает
  `read-only_streak`: `hasReadOnlyStreak()` возвращает `false`.
- `readOnlyStreak` и `readOnlyRequest` сбрасываются на границе хода, а не
  только на смене шага плана.
- Recovery-текст даёт две ветки: «ответь сейчас» для read-only и
  «отредактируй или спроси» для мутирующей задачи.
```

- [ ] **Step 3: Обновить индекс**

Добавить в `docs/specs/README.md` в раздел «Агент / execution»:

```markdown
- [Subagent health и формат tasks.list](./2026-12-14-subagent-health-and-task-list-design.md) — критерий успеха API-only сабагента и компактный список задач
```

- [ ] **Step 4: Проверить ссылки**

Run: `bun test tests/docs-link-check.test.ts tests/docs-consistency.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add docs/specs/2026-12-14-subagent-health-and-task-list-design.md \
  docs/specs/2026-12-05-tool-narration-gate-design.md \
  docs/specs/2026-11-08-read-only-streak-guard-design.md \
  docs/specs/README.md
git commit -m "docs(specs): calibrate narration, read-only streak and subagent health"
```

---

## Task 1: Narration — засчитывать narration того же хода

**Files:**
- Modify: `src/core/agent/narration-gate.ts:20-72`
- Modify: `src/core/agent/loop-llm.ts:232-237`
- Modify: `src/core/agent/constants.ts:149`
- Modify: `src/core/system-prompt-render.ts:24-26,121-122`
- Test: `tests/core/narration-gate.test.ts`
- Test: `tests/system-prompt-guidance.test.ts` (только импорт константы)

- [ ] **Step 1: Написать падающий тест**

Добавить в `tests/core/narration-gate.test.ts`:

```ts
import { hasTurnNarration, shouldGateNarration } from "../../src/core/agent/narration-gate";

describe("narration-gate: narration в том же ходе", () => {
  it("не гейтит молчаливый пакет, если строка уже была в этом ходе", () => {
    const history = [
      { role: "user", content: "пересмотри задачи" },
      { role: "assistant", content: "Смотрю задачи и код." },
      { role: "tool", content: "..." },
    ];
    expect(hasTurnNarration(history as never)).toBe(true);
    expect(shouldGateNarration("", 0, history as never)).toBe(false);
  });

  it("гейтит первый пакет, если narration в ходе ещё не было", () => {
    const history = [{ role: "user", content: "пересмотри задачи" }];
    expect(shouldGateNarration("", 0, history as never)).toBe(true);
  });

  it("не путает системную директиву с narration пользователя", () => {
    const history = [
      { role: "user", content: "пересмотри задачи" },
      { role: "user", content: "<system-summary>STUCK: ...</system-summary>" },
    ];
    expect(hasTurnNarration(history as never)).toBe(false);
  });
});
```

- [ ] **Step 2: Убедиться, что тест падает**

Run: `bun test tests/core/narration-gate.test.ts -t "narration в том же ходе"`
Expected: FAIL — `hasTurnNarration is not a function`

- [ ] **Step 3: Реализовать проверку истории**

В `src/core/agent/narration-gate.ts`:

```ts
export interface NarrationHistoryMessage {
  role: string;
  content?: unknown;
}

/** Была ли в текущем ходе (после последнего настоящего user-сообщения) строка narration. */
export function hasTurnNarration(history: ReadonlyArray<NarrationHistoryMessage>): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role === "user") {
      const text = typeof m.content === "string" ? m.content : "";
      // Директивы — тоже role:user; они не открывают новый ход.
      if (text.startsWith("<system-summary>")) continue;
      break;
    }
    if (
      m.role === "assistant" &&
      typeof m.content === "string" &&
      m.content.trim().length >= MIN_NARRATION_CHARS
    )
      return true;
  }
  return false;
}

export function shouldGateNarration(
  textContent: string,
  silentBatches: number,
  history: ReadonlyArray<NarrationHistoryMessage> = [],
): boolean {
  if (textContent.trim().length >= MIN_NARRATION_CHARS) return false;
  if (hasTurnNarration(history)) return false;
  return silentBatches < NARRATION_GATE_RETRIES;
}
```

Прокинуть `history` через `applyNarrationGate` и `gateSilentToolBatch`:

```ts
export interface NarrationGateInput {
  state: LoopState;
  contextManager: ContextManager;
  logger: Logger;
  textContent: string;
  history: ReadonlyArray<NarrationHistoryMessage>;
}

export function gateSilentToolBatch(
  sawToolCall: boolean,
  textContent: string,
  state: LoopState,
  contextManager: ContextManager,
  logger: Logger,
  history: ReadonlyArray<NarrationHistoryMessage>,
): boolean {
  if (!sawToolCall || state.repeatedToolCount > 0) return false;
  return applyNarrationGate({ state, contextManager, logger, textContent, history });
}
```

В `loop-llm.ts` передать уже доступную `history`:

```ts
gateSilentToolBatch(
  stream.sawToolCall,
  stream.textContent,
  state,
  contextManager,
  logger,
  history,
)
```

- [ ] **Step 4: Убрать дубль константы и выровнять промпт**

В `src/core/system-prompt-render.ts` заменить строку 26:

```ts
import { NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES } from "./agent/constants";
export { NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES };
```

Строки 121–122:

```ts
`NARRATION: before the FIRST tool batch in a turn write ONE short line — what you are doing and why.`,
`A silent first batch is returned unexecuted; later silent batches <=${NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES};`,
`then give facts + verdict, not a list.`,
```

Почему так, а не просто «пиши строку»: правило должно называть **последствие**
(пакет вернут), иначе модель снова проигнорирует его, как в исходной сессии.
Это тот же приём «prompt as textbook»: триггер → действие → последствие.

- [ ] **Step 5: Прогнать целевые тесты**

Run:
```bash
bun test tests/core/narration-gate.test.ts tests/core/step-narration.test.ts \
  tests/system-prompt-guidance.test.ts tests/core/silence-streak-scope.test.ts \
  tests/core/recovery-terminal.test.ts tests/session/checkpoint.test.ts
```
Expected: PASS. `step-narration:106` и `system-prompt-guidance:53` ищут подстроку `silent batches <=3` — она сохранена; меняется только начало строки.

- [ ] **Step 6: Commit**

```bash
git add src/core/agent/narration-gate.ts src/core/agent/loop-llm.ts \
  src/core/agent/constants.ts src/core/system-prompt-render.ts \
  tests/core/narration-gate.test.ts
git commit -m "fix(agent): count turn narration before gating a silent tool batch"
```

---

## Task 2: Read-only ход и сброс стрика

**Files:**
- Create: `src/modules/execution/read-only-request.ts`
- Modify: `src/modules/execution/plugin-state.ts:13-25`
- Modify: `src/modules/execution/plugin-think.ts:17-57`
- Modify: `src/modules/execution/stuck-tracker.ts:54-90`
- Modify: `src/modules/execution/stuck-detector.ts` (прокинуть методы)
- Modify: `src/i18n/en.json:1340`, `src/i18n/ru.json:1316`
- Test: `tests/modules/execution/read-only-request.test.ts` (new)
- Test: `tests/modules/execution/read-only-streak.test.ts`
- Test: `tests/execution-stuck-detector.test.ts:329`

- [ ] **Step 1: Написать падающие тесты**

`tests/modules/execution/read-only-request.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { isReadOnlyRequest, nextReadOnlyIntent } from "../../../src/modules/execution/read-only-request";

describe("isReadOnlyRequest", () => {
  it("узнаёт обзор/объяснение", () => {
    expect(isReadOnlyRequest("пересмотри описания и условия задач")).toBe(true);
    expect(isReadOnlyRequest("покажи, что сломано в стилистике")).toBe(true);
    expect(isReadOnlyRequest("why does this test fail?")).toBe(true);
  });

  it("не считает read-only задачу с мутацией", () => {
    expect(isReadOnlyRequest("проверь и исправь стилистику")).toBe(false);
    expect(isReadOnlyRequest("добавь блок правил в описания")).toBe(false);
  });

  it("steering без глаголов сохраняет прежнее намерение", () => {
    expect(nextReadOnlyIntent(true, "я про фронтенд задачи")).toBe(true);
    expect(nextReadOnlyIntent(false, "я про фронтенд задачи")).toBe(false);
  });
});
```

В `tests/modules/execution/read-only-streak.test.ts` добавить:

```ts
it("не срабатывает на read-only ход", () => {
  tracker.setReadOnlyRequest(true);
  for (let i = 0; i < 20; i++) tracker.recordToolCall("read_file", { path: `f${i}` });
  expect(tracker.hasReadOnlyStreak()).toBe(false);
});

it("сбрасывается на границе хода", () => {
  tracker.resetTurnScope();
  for (let i = 0; i < 20; i++) tracker.recordToolCall("read_file", { path: `f${i}` });
  tracker.resetTurnScope();
  expect(tracker.getReadOnlyStreak()).toBe(0);
  expect(tracker.hasReadOnlyStreak()).toBe(false);
});
```

- [ ] **Step 2: Убедиться, что тесты падают**

Run: `bun test tests/modules/execution/read-only-request.test.ts tests/modules/execution/read-only-streak.test.ts`
Expected: FAIL — модуля и методов нет.

- [ ] **Step 3: Реализовать классификатор**

`src/modules/execution/read-only-request.ts`:

```ts
/**
 * Грубая, но предсказуемая классификация хода. Не заменяет системный промпт:
 * используется только для того, чтобы soft-nudge «правь файл» не бил по
 * обзорным задачам. Мутационный глагол всегда выигрывает у обзорного.
 */
const REVIEW_RE =
  /(расскажи|покажи|объясни|пересмотри|проверь|сравни|найди|что такое|как работает|почему|summary|review|inspect|check|show|tell|what is|how does|why)/i;
const MUTATION_RE =
  /(исправь|почини|добавь|создай|удали|переименуй|обнови|измени|внедри|реализуй|напиши|fix|add|create|remove|rename|update|edit|implement|refactor|write)/i;

export function isReadOnlyRequest(text: string): boolean {
  return REVIEW_RE.test(text) && !MUTATION_RE.test(text);
}

/** Steering без глаголов не должен сбрасывать намерение, заданное первым сообщением. */
export function nextReadOnlyIntent(previous: boolean, text: string): boolean {
  if (MUTATION_RE.test(text)) return false;
  if (REVIEW_RE.test(text)) return true;
  return previous;
}
```

- [ ] **Step 4: Подключить к tracker и plugin-think**

В `plugin-state.ts` добавить поле в контекст:

```ts
lastUserMessage?: unknown;
```

В `StuckTracker` (`stuck-tracker.ts`):

```ts
readOnlyRequest = false;

setReadOnlyRequest(value: boolean): void { this.readOnlyRequest = value; }

resetTurnScope(): void {
  this.readOnlyStreak = 0;
  this.readOnlyRequest = false;
}

hasReadOnlyStreak(): boolean {
  return !this.readOnlyRequest && this.readOnlyStreak >= READ_ONLY_STREAK_THRESHOLD;
}
```

Прокинуть `setReadOnlyRequest`/`resetTurnScope` через `StuckDetector` (делегирующие методы рядом с `getReadOnlyStreak`).

В `plugin-think.ts` в блоке `lastTurnResetIteration !== turnSeq`:

```ts
if (deps.state.lastTurnResetIteration !== turnSeq) {
  deps.stuckDetector.resetTurnScope();
  deps.state.lastTurnResetIteration = turnSeq;
}
```

И до проверки stuck (после сброса):

```ts
const lastUser = typeof ctx?.lastUserMessage === "string" ? ctx.lastUserMessage : "";
if (lastUser) {
  deps.stuckDetector.setReadOnlyRequest(
    nextReadOnlyIntent(deps.stuckDetector.isReadOnlyRequest(), lastUser),
  );
}
```

- [ ] **Step 5: Переписать recovery-текст**

`src/i18n/ru.json:1316`:

```json
"exec.read_only_streak_recovery": "Вы сделали {count} read-only вызовов подряд. Если задача только на чтение или объяснение — ответьте сейчас фактами. Иначе отредактируйте файл (write_file/edit_file) или задайте короткий уточняющий вопрос."
```

`src/i18n/en.json:1340` — симметрично.

Тест `read-only-streak.test.ts:26` сейчас ждёт `edit`; заменить на `expect(msg).toMatch(/edit|ответьте|answer/i)`.

- [ ] **Step 6: Прогнать целевые тесты**

Run:
```bash
bun test tests/modules/execution/read-only-request.test.ts \
  tests/modules/execution/read-only-streak.test.ts \
  tests/execution-stuck-detector.test.ts tests/modules/execution/stuck-turn-scope.test.ts \
  tests/i18n.test.ts
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/modules/execution/read-only-request.ts src/modules/execution/plugin-state.ts \
  src/modules/execution/plugin-think.ts src/modules/execution/stuck-tracker.ts \
  src/modules/execution/stuck-detector.ts src/i18n/en.json src/i18n/ru.json \
  tests/modules/execution/read-only-request.test.ts \
  tests/modules/execution/read-only-streak.test.ts
git commit -m "fix(execution): skip read-only streak for read-only turns and reset per turn"
```

---

## Task 3: Subagent health — API-only прогон не провал

**Files:**
- Modify: `src/tools/subagent-health.ts:27-80`
- Modify: `src/i18n/en.json` (новый ключ `tool.subagent_no_work`), `src/i18n/ru.json`
- Test: `tests/tools/subagent-health.test.ts`
- Test: `tests/tools/subagent-empty-run.test.ts`

- [ ] **Step 1: Написать падающие тесты**

В `tests/tools/subagent-health.test.ts`:

```ts
it("не требует чтения файлов для API-задачи", () => {
  const task = "Обнови 3 описания задач через API и проверь результат";
  const health = { toolsOk: 3, toolsFailed: 0, filesRead: 0, filesWritten: 0, blocked: 0 };
  expect(emptyRunFailure(task, health)).toBeUndefined();
});

it("по-прежнему требует чтения для файловой задачи", () => {
  const task = "проанализируй структуру проекта";
  const health = { toolsOk: 3, toolsFailed: 0, filesRead: 0, filesWritten: 0, blocked: 0 };
  expect(emptyRunFailure(task, health)).toBeDefined();
});

it("проваливает прогон без единого успешного тула", () => {
  const task = "обнови описания";
  const health = { toolsOk: 0, toolsFailed: 0, filesRead: 0, filesWritten: 0, blocked: 0 };
  expect(emptyRunFailure(task, health)).toBeDefined();
});
```

- [ ] **Step 2: Убедиться, что тест падает**

Run: `bun test tests/tools/subagent-health.test.ts`
Expected: FAIL на первом кейсе (`API-задача` возвращает строку про файлы).

- [ ] **Step 3: Реализовать критерий**

В `src/tools/subagent-health.ts` заменить `isAnalyticalTask` на:

```ts
const FILE_EVIDENCE_RE =
  /(readme|файл|file|repo|репозитор|проект|project|код|codebase|src\b|tests?\b|директор|папк|[\w.-]+[\\/][\w./-]+)/i;

/** Требует ли задача именно файловых доказательств (а не любого успешного тула). */
export function requiresFileEvidence(task: string): boolean {
  return FILE_EVIDENCE_RE.test(task);
}
```

`emptyRunFailure`:

```ts
export function emptyRunFailure(task: string, health: RunHealth): string | undefined {
  if (health.filesRead > 0 || health.filesWritten > 0) return undefined;
  if (requiresFileEvidence(task)) {
    return t("tool.subagent_no_reads", { tools: String(health.toolsOk + health.toolsFailed) });
  }
  if (health.toolsOk === 0) {
    return t("tool.subagent_no_work", { tools: String(health.toolsFailed) });
  }
  return undefined;
}
```

Добавить ключ в оба словаря:

```json
"tool.subagent_no_work": "Субагент завершился без единого успешного вызова инструментов. Результат не принят как успех: повтори работу или честно скажи, что она не сделана."
```

- [ ] **Step 4: Обновить старые ассерты**

`tests/tools/subagent-health.test.ts:34-40` — тест `detects analytical tasks in Russian and English` переименовать в `requires file evidence` и оставить кейсы «прочитай README» → true, «напиши файл» → true (write не требует чтения, но здесь проверяется лексика; если тест проверяет `isAnalyticalTask`, заменить на `requiresFileEvidence`).

`tests/tools/subagent-empty-run.test.ts` — добавить API-only кейс.

- [ ] **Step 5: Прогнать целевые тесты**

Run:
```bash
bun test tests/tools/subagent-health.test.ts tests/tools/subagent-empty-run.test.ts \
  tests/i18n.test.ts
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/tools/subagent-health.ts src/i18n/en.json src/i18n/ru.json \
  tests/tools/subagent-health.test.ts tests/tools/subagent-empty-run.test.ts
git commit -m "fix(subagent): accept API-only work when the task does not require file reads"
```

---

## Task 4: press-f-tasks — компактный список для модели

**Files (внешний плагин):**
- Modify: `C:\Users\Alexe\.mma\plugins\press-f-tasks\api.ts:783-827`
- Modify: `C:\Users\Alexe\.mma\plugins\press-f-tasks\plugin.ts:148-157,448-468`
- Modify: `C:\Users\Alexe\.mma\plugins\press-f-tasks\ui.ts:95-104`
- Test: `api.test.ts`, `plugin.test.ts`, `ui.test.ts` рядом

- [ ] **Step 1: Написать падающий тест**

В `api.test.ts` (или `plugin.test.ts`) добавить кейс с 17 «тяжёлыми» задачами:

```ts
it("projects tasks.list to compact fields and keeps absolute total", () => {
  const tasks = Array.from({ length: 17 }, (_, i) => ({
    id: `id${i}`,
    shortId: `T${i}`,
    title: `Задача ${i}`,
    status: { name: "Бэклог" },
    description: "x".repeat(6000),
    assignees: [],
  }));
  const out = formatResponse(200, JSON.stringify(tasks), "", {
    skip: 0,
    project: "task-summary",
  });
  const parsed = JSON.parse(out);
  expect(parsed.total).toBe(17);
  expect(parsed.nextSkip).toBe(17);
  expect(parsed.items[0].description).toBeUndefined();
  expect(out.length).toBeLessThan(12000);
});
```

В `plugin.test.ts`:

```ts
it("lists all nine Frontend tasks in one model-facing call", async () => {
  // мок callExternalApi: 9 задач
  const result = await taskListHandler(...);
  expect(result.output).toContain("задач 9, показано 9");
});
```

- [ ] **Step 2: Убедиться, что тесты падают**

Run (в каталоге плагина): `bun test api.test.ts plugin.test.ts`
Expected: FAIL — `project`/`skip` не поддержаны, модель видит 1–2 задачи.

- [ ] **Step 3: Добавить проекцию и абсолютный total**

В `api.ts`:

```ts
const TASK_SUMMARY_FIELDS = ["id", "shortId", "title", "status"] as const;

function projectTask(item: unknown): unknown {
  if (!item || typeof item !== "object") return item;
  const t = item as Record<string, unknown>;
  const status = t.status && typeof t.status === "object"
    ? { name: (t.status as Record<string, unknown>).name }
    : t.status;
  return { id: t.id, shortId: t.shortId, title: t.title, status };
}

function compactJsonArray(
  value: unknown[],
  maxChars: number,
  opts: { skip?: number; project?: (item: unknown) => unknown } = {},
): string | null {
  const base = opts.skip ?? 0;
  const project = opts.project ?? ((item: unknown) => item);
  const page = (items: unknown[], returned: number) =>
    JSON.stringify({
      truncated: true,
      returned,
      total: base + value.length,
      skip: base,
      nextSkip: base + returned,
      items,
    });
  const kept: unknown[] = [];
  for (const raw of value) {
    const item = project(raw);
    const candidate = page([...kept, item], kept.length + 1);
    if (candidate.length > maxChars) break;
    kept.push(item);
  }
  return kept.length > 0 ? page(kept, kept.length) : null;
}
```

`formatResponse` получает `opts?: { skip?: number; project?: "task-summary" }` и передаёт в `compactJsonArray`:

```ts
const project = opts?.project === "task-summary" ? projectTask : undefined;
const compact = compactJsonArray(parsed, MAX_OUTPUT_CHARS, { skip: opts?.skip, project });
```

`callExternalApi` (в `plugin.ts` рядом со строкой 154) передаёт:

```ts
const skip = Number((args.params as Record<string, unknown> | undefined)?.skip) || 0;
return formatResponse(response.status, await response.text(), token, {
  skip,
  project: args.action === "tasks.list" ? "task-summary" : undefined,
});
```

- [ ] **Step 4: Показать total и nextSkip модели**

`ui.ts::tasksText`:

```ts
export function tasksText(
  tasks: TaskLike[],
  meta?: { total?: number; skip?: number; nextSkip?: number; truncated?: boolean },
): string {
  if (!tasks.length) return "press-f-tasks: задач 0. Список пуст или нет доступа.";
  const total = meta?.total ?? tasks.length;
  const from = (meta?.skip ?? 0) + 1;
  const to = (meta?.skip ?? 0) + tasks.length;
  const lines = tasks.map((t) => {
    const id = t.shortId || t.id || "—";
    return `${id} · ${statusName(t)} · ${clip(t.title, 70)}`;
  });
  const head = `press-f-tasks: задач ${total}, показано ${from}–${to}.`;
  const next = meta?.truncated && meta.nextSkip !== undefined
    ? [`Дальше: skip=${meta.nextSkip}.`]
    : [];
  return [head, ...lines, ...next, "Для tasks.get/tasks.setStatus передавай shortId или id как taskId."].join("\n");
}
```

В `plugin.ts:461-466` передать `skip`/`nextSkip` из page-descriptor:

```ts
return {
  output: tasksText(items, {
    total: Number.isFinite(parsedTotal) ? parsedTotal : items.length,
    skip: Number((data as { skip?: unknown }).skip) || 0,
    nextSkip: Number((data as { nextSkip?: unknown }).nextSkip) || undefined,
    truncated,
  }),
};
```

- [ ] **Step 5: Прогнать тесты плагина**

Run (в каталоге плагина): `bun test api.test.ts plugin.test.ts ui.test.ts`
Expected: PASS. Обновить ожидаемые заголовки в `ui.test.ts:50-56`, `plugin.test.ts:188-198,366`.

- [ ] **Step 6: Commit (в репозитории плагина, если он git; иначе — зафиксировать версию)**

```bash
git add api.ts plugin.ts ui.ts api.test.ts plugin.test.ts ui.test.ts
git commit -m "fix(press-f-tasks): compact task list with absolute total for the model"
```

- [ ] **Step 7: Перезагрузить плагин и проверить вручную**

Run: `bun run mma plugins reload` (из корня MMA; конфиг указывает на `~/.mma/plugins`)
Expected: в `mma plugins list` версия press-f-tasks 1.2.x загружена без ошибок.

---

## Task 5: Фоновый bash и plan-nudge

**Files:**
- Modify: `src/tools/bash-process.ts:137-151`
- Modify: `src/i18n/ru.json:359`, `src/i18n/en.json:380`
- Modify: `src/modules/execution/plugin-plan.ts:65-80`
- Test: `tests/bash.test.ts`, `tests/bash-process-hint.test.ts`
- Test: `tests/modules/execution/plan-nudge-mutation.test.ts`

- [ ] **Step 1: Написать падающие тесты**

В `tests/bash.test.ts` (кейс auto-promote):

```ts
it("opens the shell tag when a command is promoted to background", async () => {
  const ctx = makeCtx();
  ctx.activeToolTags = ["file", "code"];
  // команда, которая не завершится за 5 с
  const result = await bashTool.handler(ctx, { command: "sleep 6" });
  expect(result.success).toBe(true);
  expect(ctx.activeToolTags).toContain("shell");
});

it("does not widen an already-wide tag set", async () => {
  const ctx = makeCtx();
  ctx.activeToolTags = [];
  await bashTool.handler(ctx, { command: "sleep 6" });
  expect(ctx.activeToolTags).toEqual([]);
});
```

В `tests/modules/execution/plan-nudge-mutation.test.ts`:

```ts
it("does not count a background server as a file mutation", () => {
  const deps = makeDeps();
  recordPlanMutation(deps, "bash", {
    command: "python -m uvicorn app.main:app --port 8000",
    background: true,
  });
  expect(deps.state.mutationsWithoutPlan).toBe(0);
});
```

- [ ] **Step 2: Убедиться, что тесты падают**

Run: `bun test tests/bash.test.ts tests/modules/execution/plan-nudge-mutation.test.ts`
Expected: FAIL — тег `shell` не добавлен; мутация посчитана.

- [ ] **Step 3: Авто-тег при промоушене**

В `src/tools/bash-process.ts` перед сборкой `output` (после того как промоушен случился):

```ts
// Процесс ушёл в фон: без тега shell модель не видит process_log/wait/kill,
// хотя хинт ниже их называет. Пустой набор = wide; сужать его нельзя.
if (
  ctx.activeToolTags &&
  ctx.activeToolTags.length > 0 &&
  !ctx.activeToolTags.includes("shell")
) {
  ctx.activeToolTags.push("shell");
}
```

В `proc.manage_hint` (ru/en) добавить хвост:

```json
"proc.manage_hint": "Проверить вывод: process_log id={id}. Дождаться завершения: process_wait id={id}. Остановить: process_kill id={id}. Список всех: process_list. Если инструменты скрыты — enable_tools [\"shell\"]."
```

- [ ] **Step 4: Не считать фоновый сервер мутацией**

В `src/modules/execution/plugin-plan.ts::recordPlanMutation`:

```ts
if (toolName === "bash" && args.background === true) return;
```

до вычисления `isBashWrite`.

- [ ] **Step 5: Прогнать целевые тесты**

Run:
```bash
bun test tests/bash.test.ts tests/bash-process-hint.test.ts \
  tests/modules/execution/plan-nudge-mutation.test.ts \
  tests/tools/tool-visibility-contract.test.ts tests/i18n.test.ts
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/tools/bash-process.ts src/modules/execution/plugin-plan.ts \
  src/i18n/ru.json src/i18n/en.json tests/bash.test.ts \
  tests/modules/execution/plan-nudge-mutation.test.ts
git commit -m "fix(tools): expose process tools after background promotion and ignore background in plan nudge"
```

---

## Task 6: Проверка и замер

- [ ] **Step 1: Целевые тесты всех волн**

```bash
bun test tests/core/narration-gate.test.ts tests/core/step-narration.test.ts \
  tests/system-prompt-guidance.test.ts tests/core/silence-streak-scope.test.ts \
  tests/modules/execution/read-only-request.test.ts \
  tests/modules/execution/read-only-streak.test.ts \
  tests/tools/subagent-health.test.ts tests/tools/subagent-empty-run.test.ts \
  tests/bash.test.ts tests/bash-process-hint.test.ts \
  tests/modules/execution/plan-nudge-mutation.test.ts
```
Expected: PASS.

- [ ] **Step 2: Полный гейт**

Run: `bun run quality`
Expected: typecheck + frontend + check:arch + lint + fallow зелёные. Затем `bun test` — только на деплое/релизе, не на каждый ход.

- [ ] **Step 3: Живой прогон (без записи в press-f-tasks)**

Запустить из корня MMA с изолированным конфигом:

```powershell
$env:MMA_CONFIG_DIR = "$env:TEMP\mma-verify-narration"
bun run mma "Покажи список Frontend-задач и их описания, ничего не меняй" -d "E:\projects\GYM-RAT\gymrat-only-llm"
```

Проверить в свежем `session.jsonl`:
- `directive` с `exec.narration_required` — **0**;
- `tool_call` с `tasks.list` — **1–2**;
- `llm_usage` — **≤20**;
- сумма `promptTokens` — **≤600 000**.

- [ ] **Step 4: Дописать результат в анализ**

В `docs/analysis/2026-12-14-agent-drag-root-cause.md` добавить секцию `## 6. Проверка после правок` с числами до/после и ссылкой на сессию.

- [ ] **Step 5: Commit**

```bash
git add docs/analysis/2026-12-14-agent-drag-root-cause.md
git commit -m "docs(analysis): verify agent drag reduction after gate calibration"
```

---

## Порядок исполнения и review

1. Task 0 → Task 1 (самый большой эффект: −10 запросов из 48).
2. Task 2 и Task 3 можно вести параллельно: разные модули, разные тесты.
3. Task 4 — отдельный репозиторий/каталог плагина; можно параллельно с 2–3.
4. Task 5 — после 2, потому что `plugin-think` уже тронут.
5. Task 6 — только когда все волны зелёные.

**Subagent-driven:** на каждую волну — отдельный субагент, между волнами — review диффа и `bun test <файлы волны>`. Не сливать волны в один коммит: каждая должна откатываться отдельно.

**Риски и стоп-условия:**
- Если `hasTurnNarration` начнёт засчитывать narration из прошлого хода — значит, история содержит `system-summary` как user; проверить фильтр.
- Если read-only классификатор подавит легитимный stuck на задаче «проверь и исправь» — мутационный глагол должен победить.
- Если проекция `tasks.list` ломает `projects.list`/`statuses.list` — `project` включается только для `action === "tasks.list"`.
- Если авто-тег `shell` расширяет wide-набор `[]` — не пушить в пустой массив.
- Если plan-nudge перестал ловить реальные мутации `bash` — проверить, что `background:false` и `bashMutatesFiles` остались.
