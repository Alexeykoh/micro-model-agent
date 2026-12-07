# H07 — Per-субагентные параметры и worktree-изоляция

**Дата:** 2026-12-07 · **Статус:** активная спека · **Задача PFT:** `KQ5D0F` (H07)
**Источник:** [harness borrow matrix](../development/2026-11-19-harness-borrow-matrix.md) §2, строка «Пери-субагентные модели/усилия + worktree-изоляция»
**Нормативно:** [architecture v2](./2026-10-12-architecture-v2-design.md) §1 — INV-8 (один таймаут-владелец), INV-9/10 (enforcement в точке исполнения), INV-12 (fail-open только с записью), INV-13 (модуль в лог-записи)

## 1. Проблема

У MMA уже есть `config.experts` с per-expert `model`/`provider`/`tool_tags` и сахара
`expert_tag` у тула `subagent` (спека [experts model selection](./2026-11-01-experts-model-selection-design.md)).
Не доведены до сабагента `effort`, `max_turns`, `cache_ttl`, и **нет изоляции worktree**:
параллельные сабагенты пишут в один workspace. `RunPool` честно сообщает об этом
(`src/runtime/run-pool/run-pool.ts:12-14`), но для сабагентов это не просто честность,
а риск взаимно перезаписать правки.

Триггер задачи — параллельные правки в одной рабочей папке. Критерий выхода из
матрицы: `tests/tools/subagent-scope.test.ts` — выход за worktree/scope невозможен,
таймауты согласованы (INV-8).

## 2. Что меняется в контракте

### 2.1 Аргумент тула `subagent`

Новый опциональный аргумент:

```
isolation?: "worktree"
```

- По умолчанию отсутствует — поведение как сейчас (общий workspace).
- `"worktree"` — сабагент исполняется в отдельном detached worktree репозитория
  проекта, созданном из `HEAD` на момент спавна.
- Неизвестное значение отвергается схемой тула (enum), без тихого фолбэка.

Остальные новые аргументы (`effort`, `max_turns`, `cache_ttl_ms`) добавляются
только если они явно заданы в `expert_tag`; прямое указание в вызове не вводится,
чтобы не раздувать схему, которую видит 9B-модель.

### 2.2 Поля `ExpertConfig`

Расширение существующего JSON-блока `config.experts` (новых ключей registry нет):

| Поле | Тип | Смысл |
| --- | --- | --- |
| `effort?` | `"low" \| "medium" \| "high"` | Уровень рассуждения дочернего агента; если провайдер не поддерживает — честно `degraded`, не тихий сброс |
| `max_turns?` | `number` (1..200) | Потолок итераций хода сабагента; по умолчанию — текущий лимит |
| `cache_ttl_ms?` | `number` (0..3600000) | TTL кеша промпта/провайдера для этого эксперта |
| `isolation?` | `"worktree"` | Подразумевает `isolation: "worktree"` у всех вызовов с этим тегом |

Все поля опциональны; отсутствие = текущее поведение. Валидация — в
`src/config/experts.ts` (`validateExpertConfig`), без новых обязательных ключей.

### 2.3 Жизненный цикл worktree

1. Перед спавном: `git worktree add --detach <dir> HEAD`, где
   `<dir> = <MMA_CONFIG_DIR>/subagent-worktrees/<runId>`.
2. `baseDir` сабагента, всех его файловых тулов и bash — `<dir>`, а не workspace.
3. `allowed_files`/`read_only_files` считаются относительно `<dir>`; абсолютные
   пути, `..` и симлинки наружу отклоняются в точке исполнения (INV-9).
4. После завершения (успех, ошибка, отмена, таймаут) — `git worktree remove --force <dir>`
   в `finally`; при неудаче удаления — запись с причиной, не тихий успех (INV-12).
5. Создание/удаление worktree укладывается в `subagent.timeoutMs` из
   `config/timeouts.ts`; новый таймер внутри тула не заводится (INV-8).

### 2.4 Отказ

- Не git-репозиторий, занятый путь, ошибка `git worktree add` → сабагент **не стартует**,
  возвращается честная ошибка с причиной. Фолбэка на общий workspace **нет**:
  иначе изоляция неотличима от её отсутствия.
- Ошибка удаления worktree не роняет результат сабагента, но пишется в лог с
  `module: "subagent"`, `operation: "worktree.remove"`, `kind: "cleanup_failed"`.

### 2.5 Наблюдаемость

События `subagent` в `session.jsonl` получают аддитивные поля `isolation` и
`worktree` (относительный путь). Формат журнала не меняется — добавляются только
необязательные поля в уже существующей записи `type: "subagent"`; отдельной спеки
на формат не требуется (аддитивное поле внутри одного типа, без нового типа).

## 3. Волны

| Волна | Что | Файлы | Гейт |
| --- | --- | --- | --- |
| W1 | Контракт: аргумент тула, поля `ExpertConfig`, валидация, wiring `expert_tag → isolation` | `src/tools/subagent.ts`, `src/config/types-experts.ts`, `src/config/experts.ts`, `src/tools/subagent-run.ts` | `bun test tests/tools/subagent-*.test.ts tests/config-experts.test.ts` |
| W2 | Жизненный цикл worktree + scope-проверка + cleanup + логирование | `src/tools/subagent-worktree.ts` (новый), `src/tools/subagent-run.ts`, `src/tools/subagent-scope.ts` | `tests/tools/subagent-scope.test.ts`, `tests/tools/subagent-worktree.test.ts` |
| W3 | Per-expert `effort`/`max_turns`/`cache_ttl` + живой прогон двух параллельных сабагентов | `src/tools/subagent-run.ts`, `src/modules/execution/expert-provider.ts`, docs | живой прогон + `bun run quality` |

Каждая волна — отдельная ветка от `dev`, зелёные целевые тесты и `bun run quality`
перед слиянием. W2 не начинается до слияния W1.

## 4. Границы (что не делаем)

- **Не** вводим worktree-изоляцию для сессий `RunPool` — это отдельная задача,
  её комментарий остаётся честным.
- **Не** добавляем `textDocument/definition`/`references` — для поиска символов
  корректнее уже существующий `workspace/symbol` (задача S19 закрыта).
- **Не** меняем REST/SSE-контракт веба и формат `session.jsonl` (только аддитивные
  поля внутри записи `subagent`).
- **Не** трогаем enterprise/tenants — изоляция на уровне процесса, не пользователя.

## 5. Риски

- `git worktree add` на Windows чувствителен к занятым файлам и путям с пробелами —
  все вызовы через `runGit` с argv, без shell; путь экранируется аргументом, не строкой.
- Параллельные сабагенты создают worktree из одного `HEAD`; конфликт слияния
  результатов остаётся за вызывающим агентом — изоляция даёт только отсутствие
  взаимной перезаписи, не автоматический merge.
- `effort` может не поддерживаться локальной моделью — честно `degraded` с причиной
  в логе, не тихий сброс настройки.
