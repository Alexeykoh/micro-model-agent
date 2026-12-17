# Resume-контекст и tool-output: калибровка после ses_mxmul015

Дата: 2026-12-14 · Ветка: `fix/resume-context-tools` · Задача: `FDJG0A`

## Проблема

Живая сессия `ses_mxmul015` после перезагрузки и разбора `tasks.get` показала
четыре дефекта, не связанных с narration/read-only:

1. **Reload теряет историю.** Первый `llm_request` после reload содержал
   `messages=2` (system + «продолжи»), хотя до reload было 100+ сообщений.
   `checkpoint.json` хранит только счётчики `LoopState`, а `seedRunnerHistory`
   покрывает web-runner, но не главный bootstrap-путь. Модель заново искала
   F3TLCZ через git/grep/plugin; F3TLCZ-плана до reload не было (создан в
   07:02), поэтому «план потерян» — симптом потери контекста, а не plan-store.
2. **`tasks.get` отдаёт ~26 КБ.** Плагин режет объект до 12 000 символов
   невалидным JSON-фрагментом; харнесс сохраняет префикс в `.mma/context/...`;
   модель пытается парсить его `python -c` и трижды падает.
3. **`bashMutatesFiles` считает любой `python` мутацией.** Два read-only
   `python -c` дали plan-nudge «2 вызова, изменяющих файлы».
4. **`write_file` лимит 8 000.** Модель пишет `ExercisesPage.tsx` на 14 408
   символов, дважды получает отказ; `append_file` скрыт в `file-advanced`.

## Контракт

### Resume

- Главный `Agent` (bootstrap, не web-runner) подхватывает историю активной
  сессии через `seedAgentHistory` до первого LLM-запроса.
- `seedRunnerHistory` пробует `sessionId` и `activeMeta.id`; пишет
  диагностику `resume: seeded N messages` / `resume: no history`.
- Пустая история не фатальна: модель получает пустой контекст, но факт
  фиксируется в логе (`resume: no history`) — молчаливого сброса нет.
- Активный план остаётся в `plan summary provider` (ExecutionModule), отдельный
  plan-store не меняется.

### `tasks.get`

- Модели отдаётся компактный текст: `shortId · статус · title`, priority,
  category, assignees, description (до 8 000 символов с явным `truncated`),
  checklist, links, custom fields, counts.
- Полный JSON — только `params.full=true`.
- `formatResponse` получает `raw` для `tasks.get`/`tasks.list`: плагин сам
  решает, как сжать, и не режет JSON посередине.

### `write_file`

- `WRITE_CHUNK_LIMIT = 16_000` (было 8 000).
- При превышении `file-advanced` включается автоматически (если набор тегов
  не wide), чтобы `append_file` был доступен следующей итерации.
- Текст ошибки называет `append_file` и `final:true` на последнем чанке.

### `bashMutatesFiles`

- Inline-скрипты (`python|node|bun|deno|pwsh|powershell|ruby|perl|php` с
  `-c/-e/--eval/-Command`) классифицируются по write-примитивам.
- Нет write-примитива → read-only; файловый скрипт без инспекции → мутация
  (fail-open).
- `bun test`/`bun run` остаются read-only подкомандами.

## Гварды

- `tests/core/session-runner-history-diagnostic.test.ts` — seed и пустая история.
- `tests/modules/execution/bash-mutation.test.ts` — read-only/write inline-скрипты.
- `tests/write-file.test.ts` — 14K успех, 16K+ отказ + `file-advanced`.
- `~/.mma/plugins/press-f-tasks/{api,plugin,ui}.test.ts` — raw, compact `tasks.get`.
