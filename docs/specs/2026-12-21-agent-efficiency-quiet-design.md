# Тише чат, плотнее шаги, стабильнее кэш и серия надёжности

**Дата:** 2026-12-21 · **Ветка:** `feat/agent-efficiency-quiet` · **Задача:** M3FBYK
**Целевая версия:** 0.27.2 · **Связь:** бенчмарк `AXNRJB` (`bench/landing-bench/REPORT.md`),
спека narration-gate `2026-12-05-tool-narration-gate-design.md`, evals `2026-11-09-evals-design.md`.

---

## 0. Зачем

Разбор `p1-mma` (`deepseek-v4.1-flash`, `opencode-go`, чистый конфиг) показал:

- **48 видимых реплик** ассистента (5 894 симв. / 824 слова) при 77 агентских вызовах LLM —
  пользователь тонет в промежуточном шуме, хотя финальный ответ и сборка в порядке.
- **77 агентских шагов / 106 тулов**: 53 из 72 батчей — одиночный вызов, 41 `write_file`,
  14 `plan/plan_step`, 8 `browser`, 6 `process_wait/kill`; план пересоздавался 5 раз,
  шаг 7 был не закрываем по контракту, `plan_step` отключился после 3 неудач и это дало
  deadlock и финальный `exit=1` (ложный typecheck уже починен в `bcef8579`).
- **Cache hit 88.9%** (uncached prompt 446 827 токенов): 32% uncached — самодельные
  изменения схемы тулов посреди хода (`enable_tools`, авто-disable `plan_step`), ещё
  часть — повторные `issueDirective` с тем же текстом, которые вырезают и заново
  вставляют `<system-summary>` в середину истории.
- **Надёжность не доказана серией**: есть один полный прогон и ручной harness
  `bench/landing-bench/run-bench.mjs`; нет чистых порогов, агрегатов и повторяемой
  команды серии.

## 1. Границы

**Входит:**

1. **Тишина в чате (UI-only).** В `ui.verbosity === "quiet"` промежуточная narration
   (assistant-текст, пришедший вместе с tool call) не отображается в CLI и в веб-ленте
   (live + история), но сохраняется в `session.jsonl`, контексте модели и service API
   (аддитивное поле `narration: true` в `text.delta`). В `normal`/`verbose` поведение
   прежнее. Финальный ответ, ошибки/блокеры, статусы, мета и tool-события не скрываются.
2. **Плотность и стабильность кэша.**
   - схема тулов не меняется посреди хода из-за runtime-disable (отключённый тул
     по-прежнему блокируется при исполнении);
   - структурные тулы (`plan`, `plan_step`, `question`, `approve`, `enable_tools` и
     аналогичные управляющие) не авто-отключаются по счётчику неудач;
   - повторная `issueDirective` с тем же текстом — no-op (не вырезает/не добавляет
     сообщение в историю);
   - `parseEvidence` авто-ремонтирует несовпадение длины (как `parseChecks`), не отклоняя
     план целиком;
   - в системный промпт добавляется короткая строка про батчинг независимых вызовов
     (в пределах бюджета compact-core ≤910 токенов);
   - read-only файловые тулы (`read_file`, `glob`, `grep`, `list_dir`) помечаются
     `parallelizable: true`; `project_map` не трогаем (refresh пишет кэш индекса).
3. **Доказанная надёжность серией.**
   - чистое ядро `src/modules/evals/reliability.ts`: нормализация прогона, агрегаты серии
     (success rate, медиана/p95 времени/токенов/шагов, cache hit, build pass rate, доля
     таймаутов), проверка порогов с причинами;
   - тонкий `scripts/reliability-eval.ts` + `bun run evals:reliability`: запускает серию
     `mma` (`--prompts`, `--reps`, `--timeout-min`, `--thresholds`, `--out`), пишет
     `summary.json`/`verdict.json`/`summary.md`, возвращает exit 1 при провале порогов;
   - `bench/landing-bench/thresholds.json` с явными порогами и документация в
     `docs/agents/testing.md` + `bench/landing-bench/README.md`;
   - оффлайн-тесты `tests/evals-reliability.test.ts` (без сети/модели; пустая серия = fail).
4. **Версия:** задача идёт в линию **0.27.2**; фактический bump `package.json` + release-артефакты выполняются на release-prep (в этой ветке версия не поднимается, `CHANGELOG.md` без отдельной команды не трогаем).

**Не входит:**

- переписывание narration-gate/промпта (уже сделано в `bcef8579`; здесь только UI-слой);
- изменение `session.jsonl`-схемы (narration остаётся в логе как есть);
- `ui.draftMode: "live"`: там narration стримится до знания о tool call — остаётся
  явным opt-out, скрытие работает для дефолтного `after-review`;
- переезд на `toolDigest: "failures"` и массовая переделка контекста — отдельная задача;
- живые прогоны в CI (только явная команда/локально).

## 2. Контракт

### 2.1. Тишина в чате

- **INV-Q1. Narration = UI-ярлык, не удаление.** Промежуточный assistant-текст перед
  tool batch получает `kind: "narration"` в колбэке `onChunk` (второй опциональный
  аргумент; старые вызовы с одним аргументом совместимы). В `quiet`:
  - CLI (`Renderer.narration`) — не печатает;
  - web live (`stream.onText(chunk, sid, narration)`) — не создаёт `.md`, но сбрасывает
    busy-состояние;
  - web history — пропускает промежуточные assistant-сообщения, оставляя финальное;
  - service SSE — эмитит `text.delta` с `narration: true` (аддитивно; кто не читает поле,
    получает текст как раньше).
- **INV-Q2. Финальный ответ и сигналы не скрываются.** Финальные чанки идут без
  `narration`; tool-события, meta status/progress/critic/retract, ошибки и предупреждения
  отображаются в quiet как раньше.
- **INV-Q3. Доказательство остаётся.** `session.jsonl`, контекст модели и history API
  содержат narration без изменений (скрывает только рендер quiet-поверхности).
- **INV-Q4. `live` opt-out.** В `ui.draftMode: "live"` промежуточный текст не помечается
  narration и показывается как раньше.

### 2.2. Стабильный кэш и плотность

- **INV-C1. Схема тулов стабильна в пределах хода.** Runtime-disable (`state.disabledTools`)
  не удаляет тул из массива схем, отправляемых провайдеру; вызов отключённого тула
  по-прежнему отклоняется `TOOL_DISABLED` при исполнении. Turn-start snapshot/пустой
  `schemaDisabledTools` — источник фильтра; `resetTurnToolMemory` сбрасывает оба.
- **INV-C2. Структурные тулы не авто-отключаются.** `recordRepeatedToolFailure` не
  добавляет в `disabledTools` управляющие тулы (`plan`, `plan_step`, `question`,
  `approve`, `enable_tools`, `todo`, `verify`); их ошибки не приводят к deadlock схемы.
- **INV-C3. Идемпотентная директива.** Если стоящая директива с тем же `id` уже имеет
  тот же текст, `issueDirective` — no-op (история и кэш-префикс не меняются). При другом
  тексте — прежний supersede+append.
- **INV-C4. Авто-ремонт evidence.** `parseEvidence` при несовпадении длины не возвращает
  ошибку: падди́т недостающие значения `"behavioral"`, отбрасывает лишние и отдаёт
  предупреждения (по аналогии с `parseChecks`); невалидные значения — по-прежнему ошибка.
- **INV-C5. Батчинг в промпте.** В compact-core есть строка «independent tool calls —
  in ONE response»; бюджет ≤910 токенов и ≤120 символов на строку сохранены.
- **INV-C6. Параллелизм read-only.** `read_file/glob/grep/list_dir` помечены
  `parallelizable: true`; планировщик батчей исполняет соседние ≥2 параллельно; записи
  (`write_file/edit_file`) остаются последовательными.

### 2.3. Серия надёжности

- **INV-R1. Пустая серия — провал.** `evaluateThresholds` на 0 прогонов возвращает
  `passed: false` с причиной (не вакуумный успех).
- **INV-R2. Нормализация не теряет провалы.** `success = exitCode === 0 && !timedOut`;
  таймаут всегда `success=false`, даже при `exitCode=0`.
- **INV-R3. Cache hit считается честно:** mma — `cached / prompt`; opencode —
  `cacheRead / (input + cacheRead)`; нет данных — `null`, не 0.
- **INV-R4. Вердикт воспроизводим:** одинаковые входные JSON → одинаковый `verdict.json`
  (без timestamp внутри вердикта); CLI exit code 1 при любом провале порога.
- **INV-R5. Оффлайн-тесты не ходят в сеть/модель;** живая серия — только явная команда
  `bun run evals:reliability`, не входит в `quality`/CI.

## 3. Реализация (файлы)

**Тишина:** `src/core/types.ts` (`OnChunk`), `src/core/agent/draft-buffer.ts`,
`src/core/agent/loop-run.ts`, `src/core/agent.ts`, `src/core/agent/turn-run.ts`,
`src/ui/renderer.ts`, `src/cli/{repl-run,main-oneshot,daemon-repl}.ts`,
`src/modules/webui/session/{forward,run-agent}.ts`,
`src/modules/webui/daemon-events.ts`,
`src/modules/webui/assets/js/sse.ts`, `src/modules/webui/assets/js/feed/{stream,history}.ts`,
`src/modules/service/runtime/{run-task,event-bridge}.ts`,
`src/modules/service/openapi/schema-primitives.ts`, `docs/agents/service-api.md`.

**Кэш/плотность:** `src/core/agent/{failure-memory,iteration-prologue,directives,loop-state,loop-setup}.ts`,
`src/core/context/manager.ts`, `src/core/system-prompt-render.ts`,
`src/modules/execution/plan-parse.ts`, определения тулов (`src/tools/*`).

**Серия:** `src/modules/evals/reliability.ts`, `tests/evals-reliability.test.ts`,
`scripts/reliability-eval.ts`, `bench/landing-bench/thresholds.json`, `package.json`,
`docs/agents/testing.md`, `bench/landing-bench/README.md`, `docs/specs/README.md`.

## 4. Приёмка

- Тесты: narration (core/CLI/web/service), schema-stable/disable, directive idempotent,
  evidence repair, prompt guidance/snapshot, reliability core + runner seam.
- `bun run quality` зелёный; целевые `bun test` зелёные.
- Живой короткий one-shot в тихом режиме: в выводе нет промежуточной narration
  (только финал + строки действий), `session.jsonl` её содержит.
- Живой прогон `p1-mma` после фиксов: cache hit ↑ (цель ≥92%), шаги/тулы ↓ относительно
  базовых 77/106, `exitCode=0` (ложный typecheck не возвращается).
- Серия: `evals:reliability` на ≥2 промптах × ≥2 повторах даёт `summary.json` + `verdict.json`;
  оффлайн-тесты подтверждают агрегаты/пороги/exit-код без модели.
