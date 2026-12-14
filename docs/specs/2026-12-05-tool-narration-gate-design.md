# Narration-gate: молчаливый tool-батч не исполняется

**Дата:** 2026-12-05 · **Ветка:** `feat/narration-gate` · **Задача:** GYWMTC
**Связь:** разбор `ses_mxa3zq2s_lzrichfyetpssvod` (Qwen4/Strata,
`E:\LLM\docs\mma-session-qwen4-analysis.md`), `docs/agents/execution.md`,
`docs/specs/2026-10-31-system-prompt-v3-design.md` (правило narration),
INV-13 (каждое событие с `source`).

---

## 0. Зачем

Разбор живой сессии `ses_mxa3zq2s_lzrichfyetpssvod` (7 реплик, 70 LLM-запросов,
92 tool-вызова) показал: модель отдавала пакеты тулов **без единой строки текста**
— 40 assistant-сообщений с `tool_calls` и пустым `content`, 6 предупреждений
`Silent tool batches: 3 without assistant text`. Пользователь видел только строки
вызовов и дважды написал «что то ты запустался».

Текущий механизм — **постфактум**: `applyBatchSignals` считает
`consecutiveSilentBatches` уже после исполнения пакета и только на третьем молчаливом
пакете ставит директиву `narration` (`NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES = 3`).
К этому моменту первые два пакета уже отработали, а директива «скажи, что делаешь»
приходит после действия, а не до него. В той же сессии 6 директив не остановили
серию: к моменту жёсткого стопа (14) молчание успело дойти до 40 сообщений.

Корневая причина: **narration — только текст промпта, enforcement стоит после
исполнения**. Промпт уже требует «before tool batches write ONE short line», но
`ToolBatchExecutor` это требование не проверяет.

---

## 1. Границы

**Входит:**

- pre-execution проверка молчаливого пакета в `runToolBatchPhase` **до**
  `ToolBatchExecutor.execute`;
- новые константа `NARRATION_GATE_RETRIES = 2`, директива `narration` с новым
  текстом `exec.narration_required` (en/ru), диагностика `Narration gate: …`;
- тест на то, что молчаливый пакет не исполняется, а после бюджета повторов —
  исполняется (fail-safe, без вечного цикла).

**Не входит:**

- галлюцинации путей в плане (`_diff_tmp.txt`): их уже ловит `plan_step`
  deliverable-gate; усиление эскалации — отдельная задача;
- `press-f-tasks` shortId/`sortBy` — это контракт внешнего плагина, не ядра MMA;
- narration для текстовых ответов без тулов (там `resetSilenceStreak` уже работает);
- изменение `ctx`, движка или строгого allowlist тулов.

---

## 2. Контракт

### 2.1. Определения

- **Молчаливый пакет** — assistant-сообщение с `tool_calls`, у которого
  `textContent.trim().length < MIN_NARRATION_CHARS` (`MIN_NARRATION_CHARS = 8`).
  Порог тот же, что у `loop-llm` и `applyBatchSignals`, — новые числа не вводятся.
- **Бюджет повторов** — `NARRATION_GATE_RETRIES = 2`. Счётчик — существующее поле
  `state.consecutiveSilentBatches`; новых полей состояния и изменений checkpoint нет.

### 2.2. Инварианты

- **INV-N1. Молчаливый пакет под бюджетом не исполняется.** Если
  `consecutiveSilentBatches < NARRATION_GATE_RETRIES`, `runLlmPhase` возвращает
  `continue` до `runToolBatchPhase`, поэтому `ToolBatchExecutor.execute` не
  вызывается: ни `tool_call`, ни `tool_result`, ни пользовательские side effects
  не появляются. Гейтированный вызов не попадает и в duplicate-детекцию —
  повторная попытка не считается «уже сделанной». Вместо этого харнесс ставит
  директиву; следующий LLM-вызов получает шанс переиздать пакет с narration.
- **INV-N2. Гейт не может зациклиться.** После `NARRATION_GATE_RETRIES` молчаливых
  пакетов пакет исполняется обычным путём; жёсткий стоп
  `HARD_STOP_SILENT_BATCHES = 14` не меняется. Никакого «блокировать до текста».
- **INV-N3. Каждый гейт наблюдаем.** Ставится `directive` с текстом
  `exec.narration_required` (пишется в `session.jsonl` через harness-sink, как
  остальные `system_summary`) и `logger.diagnostic("warn", "Narration gate: …")`.
- **INV-N4. Не-молчаливое поведение не меняется.** Пакет с narration исполняется
  сразу; `resetSilenceStreak` снимает директиву `narration`; `applyBatchSignals`
  продолжает считать серию для уже исполненных пакетов.

### 2.3. Алгоритм

1. `runLlmPhase` получил ответ LLM с `sawToolCall`.
2. До `recordLlmOutput` и `detectRepeatedToolCall` вызывается
   `gateSilentToolBatch`.
3. Если `textContent` не молчаливый — `false`, пакет идёт обычным путём.
4. Если молчаливый и `consecutiveSilentBatches < 2`:
   - `consecutiveSilentBatches += 1`;
   - `narrationNudged = true` — чтобы постфактум-директива на пороге 3 не
     дублировала текст;
   - `issueDirective(contextManager, "narration", t("exec.narration_required", { count }))`;
   - `logger.diagnostic("warn", …)`;
   - `runLlmPhase` возвращает `continue`, батч и дубликат-детекция не запускаются.
5. Если молчаливый и `consecutiveSilentBatches >= 2` — `false`, пакет исполняется;
   `applyBatchSignals` инкрементирует счётчик дальше, но из-за `narrationNudged`
   повторную директиву не ставит. Жёсткий стоп остаётся на 14.
6. Если следующий ответ содержит narration, `loop-llm` вызывает
   `resetSilenceStreak`: счётчик и `narrationNudged` обнуляются, директива
   снимается.
7. Гейт не перекрывает структурную защиту от повторов: при уже начавшейся серии
   одинаковых вызовов (`repeatedToolCount > 0`) пакет идёт в обычную
   duplicate-детекцию, иначе гейт мог бы скрыть жёсткий стоп.

### 2.4. Текст директивы

`exec.narration_required` (модельный текст, через `t()` как остальные директивы):

> Твой предыдущий пакет инструментов НЕ выполнен: перед вызовом не было ни одной
> строки пользователю. Повтори те же вызовы и начни с ОДНОЙ короткой строки — что
> делаешь и зачем. Если вызовы были неверны, исправь их.

EN-вариант — та же мысль; ключи `en`/`ru` симметричны (`tests/i18n.test.ts`).

### 2.5. Наблюдаемость

- `session.jsonl`: `directive` (`event: "system_summary"`) с текстом
  `exec.narration_required` — видно, что и на какой итерации сказано модели.
- `app.jsonl`: `warn`-диагностика `Narration gate: silent tool batch not executed
  (N/2)`.
- Гейтированный пакет не пишет `assistant`/`tool_call`/`tool_result`: он не
  исполнялся, и притворяться, что модель что-то вызвала, нельзя. По той же
  причине он не попадает в context-log и в duplicate-детекцию.

---

## 3. Почему не альтернативы

| Вариант | Почему нет |
|---|---|
| Только промпт | Уже есть в системном промпте (`NARRATION: before tool batches write ONE short line`), модель его игнорирует — 40 молчаливых сообщений в сессии. |
| Директива после первого пакета (порог 1) | Всё ещё после side effects; пользователь видит результат раньше, чем объяснение. |
| Синтетическая строка в UI от харнесса | Маскирует симптом: модель остаётся молчаливой, а narration не становится частью её вывода; ломает single-writer стиля (STYLE.md). |
| Блокировать молчание навсегда | Слабая модель, не умеющая narration, зависнет до `maxToolIterations`; нужен fail-safe. |

---

## 4. Тесты

Файл `tests/core/narration-gate.test.ts`:

| Случай | Ожидание |
|---|---|
| `shouldGateNarration("", 0/1)` | `true` |
| `shouldGateNarration("", 2)` | `false` (бюджет исчерпан) |
| `shouldGateNarration("проверяю файлы", 0)` | `false` |
| `runLlmPhase` с молчаливым tool call | `kind="continue"`, счётчик 1, `narrationNudged=true`, директива в `added`, `lastToolSignature` не записан |
| второй молчаливый tool call | `kind="continue"`, счётчик 2 |
| третий молчаливый tool call | `kind="ok"` с `toolCalls`, счётчик остаётся 2 (инкремент делает `applyBatchSignals` при исполнении) |
| tool call с narration | `kind="ok"`, счётчик 0, директива снята |

Плюс существующие `tests/core/step-narration.test.ts`,
`tests/core/silence-streak-scope.test.ts` и `tests/core/loop-duplicate-stop.test.ts`
должны остаться зелёными: постфактум-порог, жёсткий стоп и duplicate-защита
не меняются.

---

## 5. Риски и компромиссы

- **Две лишние LLM-итерации** на серию молчания. Это цена видимости; бюджет
  ограничен `NARRATION_GATE_RETRIES = 2`, дальше поведение прежнее.
- **Prompt-cache**: директива добавляет `<system-summary>` в контекст и рвёт
  prefix-cache — но ровно там, где без неё пользователь уже ничего не видит;
  текущая постфактум-директива делает то же самое.
- **Слабая модель повторяет молчаливый вызов** → после 2 повторов пакет всё равно
  исполняется; зависания нет.
- **Duplicate-защита имеет приоритет.** Гейт пропускает пакет, если серия
  одинаковых вызовов уже началась (`repeatedToolCount > 0`), иначе он мог бы
  скрыть жёсткий стоп.

---

## 2026-12-14 calibration

Сессия `ses_mxmturcq_hspgqgziugleabdg`: 11 narration-отказов, из них 10 — на
второй пакет уже озвученного шага (narration была за 1–2 tool-вызова до пакета).
Гейт ругался не на «немой поток», а на отсутствие строки непосредственно перед
каждым пакетом.

- **Narration из предыдущего assistant-сообщения того же хода засчитывается.**
  `hasTurnNarration(history)` идёт от конца истории до первого не-`system-summary`
  user-сообщения; найденный assistant-текст ≥ `MIN_NARRATION_CHARS` снимает гейт.
  Первый пакет «с холода» по-прежнему отклоняется.
- **Один источник константы.** `NARRATION_DIRECTIVE_AFTER_SILENT_BATCHES`
  объявлена только в `src/core/agent/constants.ts`; `system-prompt-render.ts`
  импортирует и реэкспортирует её.
- **Промпт называет последствие.** `before the FIRST tool batch in a turn write
  ONE short line`; `A silent first batch is returned unexecuted`; далее
  `silent batches <=3`. Прежняя формулировка «before tool batches … silent
  batches <=3» разрешала ровно то, что гейт запрещал.
- **Инвариант.** Пакет с narration в текущем ходе исполняется сразу; постфактум-
  директива после 3 молчаливых пакетов не меняется; duplicate-защита и жёсткий
  стоп не меняются.
- **Гварды.** `tests/core/narration-gate.test.ts` (новый кейс «narration уже
  была в ходе»), `tests/core/step-narration.test.ts`,
  `tests/system-prompt-guidance.test.ts`, `tests/core/silence-streak-scope.test.ts`.
