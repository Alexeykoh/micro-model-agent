# Agent Efficiency Fix Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Убрать регулярные провалы агента на разведке/интеграциях: ложные остановки хода, многоминутные ожидания, повторные круги после маскировок DLP, ошибочные ретраки гейтов и нерабочие контракты плагинов.

**Architecture:** 11 независимых волн по одной ветке на задачу. Сначала чиним дешёвые и самые частые причины (ложные failed batches, таймауты/фон, широкие сканы, DLP, аудит). Затем — промпт и видимость тулов, вложения, гейты, плагин `cloud-suite`. Контрактных изменений публичного API/`session.jsonl` в задачах нет — спеки не требуются; если при реализации появится новое поле события — сначала спека по правилу AGENTS §2.

**Tech Stack:** Bun + TypeScript, `bun test`, Biome, внешний плагин `~/.mma/plugins/cloud-suite` (тесты рядом с кодом).

**Дата:** 2027-01-02. **Основание:** разбор 30 сессий из `~/.mma/sessions` + 11 детальных (`ses_myeoe4oz…` и 10 предыдущих).

---

## Доказательная база (что именно повторяется)

| Симптом | Сессии / цифры |
| --- | --- |
| Ложный `stalled` после «ничего не найдено» | `ses_myeoe4oz`: 16 failed batches → принудительный финал на 49-й итерации; 22 `success:false`, из них 16 — bash-пробы (`findstr`/`dir`/`reg query` → exit 1). Причина: `failedBatchesTotal` в `tool-batch-signals.ts`. |
| Ожидание инструментов съедает ход | `ses_myeoe4oz`: 690 с хода, 471 с ожидания (68%): `process_wait` 317 с, `bash` 74 с, `web_fetch` 53 с. 10 `process_wait`, команды уходят в фон после 5 с. |
| Фон убивается на границе хода | `ses_myeoe4oz`: загрузка 72.5 МБ стартовала с `background:true` и остановлена `stopTurnProcesses` при форс-финале. |
| Широкий скан диска/дома вместо проекта | `ses_myeoe4oz` (`Get-ChildItem C:\ E:\ -Recurse` 31–110 с), `ses_my5wh79m` (`dir /b /s fucktorio` из home, `grep .` 30 с таймаут), `ses_my9vtemg` (поиск картинки по всему диску 17 итераций). |
| DLP-плейсхолдеры ломают действия и файлы | `ses_my5wh79m`: `<PII:…>`/`<PATH:…>` в аргументах, 2 × `egress_degraded`, `delete_file` не сработал, `approve` ждал 27 с дважды. `ses_myeoe4oz`: маска путей → повторный скан на 25 с. |
| Секрет в транскрипте | `ses_my9whsn3`: `type settings.json` вывел `icloudAppPassword` в `session.jsonl`. |
| Аудит гоняет чужой проект и режет готовую задачу | `ses_my5wh79m`: Factorio-контейнер поднят и здоров, но `resolveTestProject(home)` нашёл вложенный чужой тест → `fallow` упал по `FALLOW_SKIP_BINARY_VERIFY` → 2 retract-а, 30-секундный grep. |
| Гейты ретраят то, что нельзя исправить | `ses_myeoe4oz`: критик ретраит ответ после форс-финала с отключёнными тулами, требует «обновление не сделано» и «веб-подтверждения» цифр из GitHub API (в evidence считаются только `web_fetch`). `ses_my1oapxs`: success-claim сработал на подсказке `bash git` после уже успешного `git diff`. `ses_my9y1m9i`: 4 вердикта критика из-за отсутствующих Google-кредов. |
| Календарь/почта iCloud врут | `ses_my9vdi4d`, `ses_my9v3ipl`, `ses_my9uz7ie`, `ses_my9uwdhh`, `ses_my9whsn3`, `ses_mya2hvu6`: `calendar_list(days=30)` возвращает события 2016–2026 (мастера RRULE не разворачиваются); `mail_read` отдаёт пустое тело или падает `raw.split`. Часть правок плагина уже внесена 30.12 12:08 — перед работой smoke-проверить. |
| Вложение не подсказано агенту | `ses_my9vtemg`: картинка пользователя лежит в `~/.mma/sessions/<id>/images/`, но путь не попал в контекст; агент искал PNG по диску и не дошёл до события. |
| Промпт противоречит сам себе | `system-prompt-render.ts`: «PLAN (MANDATORY)» + «Plan tools are hidden by default — enable_tools core»; «never browse with glob/grep/read_file/bash»; `plan` включается на 45-й итерации из 49. Плюс блок MCP перечисляет ~30 locked-тулов в системном промпте. |

---

## Файловая карта

| Задача | Ветка | Основные файлы |
| --- | --- | --- |
| T1 no-match классификация | `fix/agent-no-match-stall` | `src/tools/bash-no-match.ts` (new), `src/tools/bash-process.ts`, `src/tools/bash.ts`, тесты |
| T2 таймауты и фон | `fix/agent-bash-lifecycle` | `src/config/timeouts.ts`, `src/modules/processes/registry.ts`, `src/tools/bash-process.ts`, `src/core/agent/turn-process-cleanup.ts`, тесты |
| T3 защита от широких сканов | `fix/agent-wide-scan-guard` | `src/tools/bash-scan-guard.ts` (new), `src/tools/bash.ts`, тесты |
| T4 промпт: правда и поведение | `fix/agent-prompt-behavior` | `src/core/system-prompt-render.ts`, `tests/core/system-prompt-*`, `tests/system-prompt-guidance.test.ts` |
| T5 видимость тулов и каталог | `fix/agent-tool-visibility` | `src/core/bootstrap/tool-visibility.ts`, `src/core/bootstrap/modules-prompt.ts`, `src/tools/enable-tools.ts`, `src/modules/mcp/tool-shape.ts`, тесты |
| T6 вложения в контекст | `fix/agent-attachment-context` | `src/core/agent/turn-user-input.ts`, `src/core/agent/turn-run.ts`, `src/core/agent/turn-run.ts` / auto-tags, i18n, тесты |
| T7 DLP: rehydrate и секреты | `fix/dlp-token-integrity` | `src/modules/security/data-policy/*`, `src/modules/providers/sanitizing.ts`, `src/tools/path-guards.ts`, `src/tools/approve.ts`, тесты |
| T8 аудит: свой проект только | `fix/audit-test-scope` | `src/modules/execution/audit-test-project.ts`, `audit-test-run.ts`, `audit-runners.ts`, `audit-test-cache.ts`, тесты |
| T9 гейты: critic/claim | `fix/agent-gate-calibration` | `src/core/agent/loop-final.ts`, `src/modules/critic/*`, `src/core/hallucination/success-claim.ts`, тесты |
| T10 cloud-suite | `fix/cloud-suite-calendar-mail` (в `~/.mma/plugins/cloud-suite` или его репо) | `icloud.ts`, `plugin.ts`, `icloud.test.ts`, `plugin.test.ts`, `README.md` |
| T11 проверка и метрики | `chore/agent-efficiency-verify` | `docs/analysis/2027-01-02-agent-efficiency-fix.md` (new), прогоны |

---

## T1. Не считать «ничего не найдено» провалом тула

**Приоритет:** P0 · **Ветка:** `fix/agent-no-match-stall`

**Проблема:** `ToolCallRunner.finalize` (`src/core/agent/tool-batch-calls.ts:193`) помечает любой `success:false` как `anyToolFailed`. Bash-проба `findstr`/`dir`/`reg query` возвращает exit 1 при нормальном отрицательном ответе → копится `failedBatchesTotal` → `stalled` → форс-финал посреди задачи.

**Изменения:**
- `src/tools/bash-no-match.ts` (new, ≤300 строк): чистая функция
  `classifyNoMatch(command: string, code: number, output: string): boolean` —
  true для read-only команд-проб (`findstr`, `find`, `Select-String`, `dir`, `dir /b`, `where`, `reg query`, `Test-Path`, `if exist`), когда код ≠ 0 и в выводе нет синтаксической ошибки/`не является внутренней или внешней командой` (такие ошибки ОСТАЮТСЯ провалами).
- `src/tools/bash-process.ts` / `src/tools/bash.ts`: после `decorateCommandOutput` если `classifyNoMatch(...)` — вернуть `success: true` с тем же выводом и строкой-маркером `(no matches — read-only probe)`. Синтаксис/таймаут/опасная команда остаются `success:false`.
- Тесты:
  - `tests/tools/bash-no-match.test.ts` (new): `findstr` пусто/exit 1 → success true; `dir` несуществующего пути (RU/EN) → success true; `head` не найден / неверные кавычки → success false.
  - `tests/core/tool-batch-no-match.test.ts` (new или в `tests/core/stall-window.test.ts`): 16 пакетов с no-match не увеличивают `failedBatchesTotal` и не дают `finalize:"stalled"`; чередование no-match + реальный провал даёт `finalize` только на реальных провалах.

**Шаги:**
1. Добавить падающий тест `tests/tools/bash-no-match.test.ts`.
2. Запустить `bun test tests/tools/bash-no-match.test.ts` — FAIL.
3. Реализовать `classifyNoMatch` и подключить в `bash-process.ts` (ветка завершившейся команды до `return { success: code === 0, output }`).
4. Прогнать `bun test tests/tools/bash-no-match.test.ts tests/tools/bash.test.ts tests/core/stall-window.test.ts`.
5. Живая проверка: воспроизвести 20 `findstr`-проб в `bun run mma "<запрос с заведомо отсутствующим словом>"` и убедиться, что ход не завершается `stalled` (запись в `session.jsonl`: нет `tool_batch.stall` на 16-м пакете).

**Готово, когда:** 2 новых теста зелёные, `bun run quality` зелёный, в session.jsonl нет ложного `stalled` на серии отрицательных проб.

---

## T2. Таймауты и жизненный цикл фоновых процессов

**Приоритет:** P0 · **Ветка:** `fix/agent-bash-lifecycle`

**Проблема:** `BASH_GRACE_MS=5000` — короткие `Invoke-RestMethod` (5–10 с) уходят в фон и требуют `process_wait` (317 с ожиданий в целевой сессии). `stopTurnProcesses` убивает **все** процессы хода, включая осознанно запущенный `background:true` download.

**Изменения:**
- `src/config/timeouts.ts`: `BASH_GRACE_MS = 5_000` → `15_000`; JSDoc обновить (обоснование: 5 с не хватает для одного сетевого запроса; 15 с не ломает интерактив, т.к. продвижение в фон остаётся).
- `src/modules/processes/registry.ts`: в `ProcessEntry`/`start` добавить `origin: "explicit" | "auto"` (по умолчанию `"auto"`).
- `src/tools/bash-process.ts`: передавать `origin: opts.explicitBackground ? "explicit" : "auto"` в `processRegistry.start`.
- `src/core/agent/turn-process-cleanup.ts`: `stopTurnProcesses` пропускает `origin === "explicit"`; авто-промоутнутые (скан/сон) убиваются как раньше. В диагностике явно `stopped N auto-promoted process(es); kept M explicit background`.
- `src/i18n/en.json` и `ru.json`: обновить текст `proc.promoted_hint` при необходимости (число мс подставляется).
- Тесты:
  - `tests/tools/process-wait.test.ts` / `tests/bash-process-hint.test.ts`: grace 15 с читается из `BASH_GRACE_MS` (использовать `setBashGraceMs` в тестах, не спать реально).
  - `tests/process-exit-cleanup.test.ts` (расширить): `stopTurnProcesses` убивает `auto`, оставляет `explicit`; при следующем ходе процесс доступен через `process_list`.

**Шаги:**
1. Тест на `origin`/cleanup — FAIL.
2. Изменить `timeouts.ts`, `registry.ts`, `bash-process.ts`, `turn-process-cleanup.ts`.
3. `bun test tests/tools/process-wait.test.ts tests/tools/process-policy.test.ts tests/process-exit-cleanup.test.ts` + `bun run quality`.
4. Живой прогон: команда-загрузка `background:true` переживает завершение хода; `process_list` в следующем ходе её видит; автопромоутнутый `ping -n 30` — убит.

**Готово, когда:** тесты зелёные; в `session.jsonl` после форс-финала `background:true` процесс не остановлен, а auto-promoted остановлен; время хода на сетевом запросе без `process_wait` уменьшилось (замер до/после в T11).

---

## T3. Защита от широких рекурсивных сканов

**Приоритет:** P0 · **Ветка:** `fix/agent-wide-scan-guard`

**Проблема:** агент запускает `Get-ChildItem -Path 'C:\','E:\' -Recurse`, `dir /b /s` из домашней папки, `grep` по home — 25–110 с и нулевой результат.

**Изменения:**
- `src/tools/bash-scan-guard.ts` (new): `wideScanHint(command: string, workdir: string, baseDir: string): string | null`:
  - срабатывает на `Get-ChildItem`/`gci`/`dir`/`ls`/`find` с флагами рекурсии (`-Recurse`, `/s`, `-r`) к целям: корень диска (`C:\`, `E:\`, `C:/`, `E:/`), `%USERPROFILE%`/`~`/`$HOME`, `%APPDATA%`, `%ProgramData%`, либо когда `workdir`/`baseDir` — сам home/корень диска и цель — `.`/`..`;
  - для `grep`/`rg`/`Select-String` по `.` при `baseDir` = home/корень — тоже hint;
  - **не** срабатывает на относительный подкаталог проекта (`Get-ChildItem -Recurse -Filter *.ts src`, `dir /b /s Launcher`).
  - Возвращает короткий hint (i18n `bash.wide_scan_hint`): «Не сканируй корень/домашнюю папку рекурсивно. Сначала list_dir рабочей папки; для поиска используй glob/grep в конкретном подкаталоге или укажи workdir проекта.»
- `src/tools/bash.ts`: перед запуском (рядом с `assertShellNotDestructive`) — если `wideScanHint` не null, вернуть `{ success:false, output: hint }` (это не `egress`, просто отказ с подсказкой; в тестах проверить, что не тратит время).
- `src/i18n/en.json`, `ru.json`: ключ `bash.wide_scan_hint`.
- Тесты: `tests/tools/bash-wide-scan-guard.test.ts` (new): блокирует перечисленные команды, пропускает легитимные `dir /b /s Launcher`, `Get-ChildItem -Recurse src -Filter *.ts`; проверка `workdir` = проект vs home.

**Шаги:**
1. Написать падающий тест на матрицу команд (блокирует/пропускает).
2. Реализовать `wideScanHint`, подключить в `bash.ts` до `runBashCommand`, добавить i18n.
3. `bun test tests/tools/bash-wide-scan-guard.test.ts tests/tools/bash-scope.test.ts tests/tools/bash-block-alternative.test.ts`.
4. Живой прогон в `E:\games\Grand Theft Auto VI`: команда `dir /b /s "Launcher"` проходит; `dir /b /s C:\` отклоняется с подсказкой за <100 мс.

**Готово, когда:** тест зелёный; в сессии `ses_myeoe4oz`-подобный сценарий не порождает ни одного 25–110-секундного скана.

---

## T4. Промпт: убрать противоречия и задать дешёвое поведение

**Приоритет:** P1 · **Ветка:** `fix/agent-prompt-behavior`

**Проблема:** 14k символов системного промпта содержат взаимоисключающие правила и не учат главному: сначала посмотреть рабочую папку/вложение, уточнить неоднозначное, переиспользовать успешные идентификаторы, читать handle через `read_file`/`grep`, а не повторять команду.

**Изменения (`src/core/system-prompt-render.ts`):**
- Заменить строки 102–103 (`WORKSPACE TOOLS need a named path… never browse with glob/grep/read_file/bash`) на 4 короткие строки:
  - `FILES: use list_dir to locate, then glob/grep/read_file inside the workspace.`
  - `bash is for real commands (build/test/git/system tools), not for directory listing or reading files.`
  - `Before any web search or disk scan, check the workspace and session context.`
  - `Never recursively scan drive roots or the home directory; scope to the project folder.`
- В блок `SCOPE/ask` добавить:
  - `If a product/name is ambiguous after one cheap check, ask via "question" — do not guess (e.g. two launchers with similar names).`
  - `Reuse exact identifiers/paths/ids from successful tool results; do not re-derive them from the user message.`
  - `If output is saved to a handle, read it with read_file/grep; never re-run the same fetch/command for the same data.`
  - `If a tool result looks unexpectedly empty (0 events / not found), verify the input before digging into source code.`
- Не раздувать: каждая строка ≤120 символов (гейт `tests/core/system-prompt-line-length.test.ts`), компактный core ≤910 токенов (`tests/core/system-prompt-compact.test.ts`).
- Тесты: обновить golden snapshot (`bun test -u tests/core/system-prompt-compact.test.ts` осознанно), добавить проверки фраз в `tests/system-prompt-guidance.test.ts` / `tests/core/prompt-*.test.ts`; прогнать `bun test tests/core/system-prompt-compact.test.ts tests/core/system-prompt-line-length.test.ts tests/system-prompt-guidance.test.ts`.

**Шаги:**
1. В тестах зафиксировать новые обязательные фразы и отсутствие старой «never browse…».
2. Править `system-prompt-render.ts`; обновить snapshot.
3. `bun test tests/core tests/system-prompt-guidance.test.ts`; `bun run quality`.
4. Живой прогон `bun run mma "проверь обновление текила лаунчер"` в песочнице: проверить session.jsonl — первый батч смотрит workspace (`list_dir`), не `C:\`/`E:\` рекурсию.

**Готово, когда:** snapshot обновлён, тесты зелёные, системный промпт не длиннее прежнего (замерить `systemChars` в `session.jsonl`).

---

## T5. Видимость тулов: plan доступен сразу, каталог не шумит

**Приоритет:** P1 · **Ветка:** `fix/agent-tool-visibility`

**Проблема:** промпт требует план, но `plan`/`plan_step` скрыты до `enable_tools core` (в целевой сессии включены на 45/49 итерации). MCP-блок перечисляет ~30 locked-тулов с описаниями; `enable_tools` пишет «доступны со следующего хода» вместо итерации.

**Изменения:**
- `src/core/bootstrap/tool-visibility.ts`: при `config.autoPlan === true` (дефолт) и `enableOnDemand` — добавлять `"core"` в стартовый `activeToolTags` **или** точечно добавлять `plan`/`plan_step` (выбрать меньшее по токенам: `plan` schema большая; альтернатива — авто-сид `core` по намерению «несколько шагов/файлы/установка» в `auto-tags.ts`). Зафиксировать в тесте, что `plan` есть в первом LLM-запросе при `autoPlan:true`.
- `src/core/bootstrap/modules-prompt.ts:74-76`: убрать «Plan tools are hidden by default — enable_tools core when needed.», заменить на «Plan tools are available; check <system-summary> for an active plan before creating a new one.»
- `src/tools/enable-tools.ts`: «from the next turn» → «from the next iteration» (и в en/ru i18n-сообщениях).
- `src/modules/mcp/tool-shape.ts` `buildMcpPromptBlock`: для не-включённых (locked) MCP-тулов выводить только `[server] N tools — enable_tools mcp` вместо полного списка имя+описание; полный список отдавать после включения тега. Тест `tests/mcp-tool-tags.test.ts`/новый на бюджет блока.
- `src/core/system-prompt-render.ts` (large): убрать строку «MCP servers … call their tools when relevant» или заменить на «MCP tools are locked; enable_tools mcp».
- Тесты: `tests/core/tool-visibility.test.ts`, `tests/core/prompt-tool-visibility.test.ts`, `tests/mcp-tool-tags.test.ts`, `tests/core/prompt-compact.test.ts` (обновить snapshot осознанно).

**Готово, когда:** в первом запросе `plan` доступен; `systemChars` не вырос (MCP-блок сокращён сильнее, чем добавлена schema plan); все перечисленные тесты + `bun run quality` зелёные; живой прогон показывает `plan` в `tool_defs` первой итерации.

---

## T6. Вложения: сказать агенту, где лежит картинка сессии

**Приоритет:** P1 · **Ветка:** `fix/agent-attachment-context`

**Проблема:** `recordUserInput` сохраняет картинки в `<sessionDir>/images/` (`persistUserImages`), но в контекст не пишет путь/факт вложения; после вопроса пользователя «изучи картинку» агент ищет PNG по всему диску (`ses_my9vtemg`).

**Изменения:**
- `src/core/agent/turn-user-input.ts`: после `persistUserImages` при `userImageRefs?.length` добавить в `contextManager` короткое служебное сообщение (или подмешать в текст пользовательского сообщения? лучше отдельный `role:"user"` `<system-summary>` — но проверить, что не создаёт новый ход/нарушает narration; безопаснее — часть того же user-сообщения? см. `tests/core/turn-user-input.test.ts`). Текст: `<attachments>Image saved in session: <path>. If you need to inspect it again, call attach_image with this path.</attachments>`; путь — абсолютный из `SessionManager.getSessionDirectory(id)+/images/<file>`; DLP замаскирует его токеном, который вернётся при вызове `attach_image`.
- `src/core/agent/turn-run.ts` / `src/tools/auto-tags.ts`: при `contextManager.hasPendingImages()` гарантированно добавлять теги `vision`+`image` (даже если текст без слова «картинка»); тест на `seedToolTags`/turn-run.
- i18n `en.json`/`ru.json`: ключ `image.attached_path_hint`.
- Тесты: `tests/core/turn-user-input.test.ts` (новая проверка: в контексте есть путь сохранённой картинки и нет утечки при пустых images), `tests/tools-auto-tags.test.ts` (pending image → vision/image), `tests/core/tool-batch-images.test.ts` регрессия.

**Готово, когда:** тесты зелёные; живой прогон с приложенной картинкой: после ответа на `question` агент вызывает `attach_image` по пути из контекста, а не сканирует диск.

---

## T7. DLP: плейсхолдеры должны возвращаться в аргументы; секреты — не в лог

**Приоритет:** P0 (безопасность + рабочий цикл) · **Ветка:** `fix/dlp-token-integrity`

**Проблема:**
1. `ses_my5wh79m`: токен `<PII:…>`/`<PATH:…>` из результата тула пришёл в аргументы `delete_file` и не был расшифрован (`egress_degraded`), затем `approve` дважды ждал 27 с; `path-guards` заменил путь на `‹PATH›` и отклонял.
2. `ses_my9whsn3`: `type settings.json` вывел iCloud app password в контекст/`session.jsonl`.
3. `ses_myeoe4oz`: маски путей заставили повторять поиск.

**Диагностика (сначала воспроизвести, потом чинить):**
- `tests/security/dlp-json-arguments.test.ts` / `tests/providers/egress-provider.test.ts`: добавить сценарий «sanitizeChat выдал `<PATH:hex>` в tool-результате → модель вернула этот токен в tool_call аргументах (JSON) на следующем запросе → `SanitizedProvider`/`rehydrateArgs` подставил реальное значение». Проверить, что карта токенов берётся по тому же ключу сессии (`entry.getSessionId?.() ?? entry.sessionId`, `egress-provider.ts:177-184`), что `filterOutput(args)` не превращает уже валидный токен в новый/неизвестный, и что `rehydrate` не вызывается на уже замаскированном значении второй раз.
- Найти и устранить причину unknown placeholder: проверить `filterOutput` в `SanitizingProvider.chat` (`sanitizing.ts:171-180`): для `chunk.type==="tool_call"` применять `filterOutput` только к новым реальным значениям, а не к уже готовым токенам; либо сначала `rehydrateToolArguments`, затем `filterOutput`. Покрыть тестом оба порядка.
- `src/tools/path-guards.ts`/`delete-file.ts`/`approve.ts`: если в аргументе всё же пришёл неразрешённый плейсхолдер, возвращать `errorMeta.retryable:false` с подсказкой «повтори вызов, передав тот же <PATH:hex> из результата»; `approve` не должен запрашивать подтверждение для неразрешённого плейсхолдера.
- Секреты плагинов: `src/modules/security/data-policy` + загрузчик плагинов (`src/modules/plugins/*`): при загрузке настроек плагина значения с `secret: true` из `settingsSchema` регистрировать как известные секреты сессии (экспорт реестра в egress-детектор) — или как минимум маскировать файлы `plugins/**/settings.json` при чтении `read_file`/`bash` (`type`/`cat`/`Get-Content`). Тест: `tests/security/dlp-app-password.test.ts` + новый `tests/security/plugin-secret-settings.test.ts`: `read_file`/`bash type` файла настроек не отдаёт значение секрета в `role:"tool"` и в `session.jsonl`.
- Маски путей в результатах: `src/modules/security/data-policy/project.ts` — не маскировать пути **внутри baseDir** (или отдавать workspace-relative путь), чтобы `Get-ChildItem`/`dir /b /s` в проекте оставались читаемыми модели; внешние пути (home/System) маскировать как сейчас. Тест в `tests/security/` на baseDir-relative vs внешний путь.

**Готово, когда:** регрессионные тесты падали до правки; живой сценарий на временной песочнице (создать файл → `list_dir` → `delete_file` с токеном → успех без approve-цикла) проходит; `type settings.json` не содержит секрета в session.jsonl; `bun run quality` зелёный.

---

## T8. Финальный аудит: не гонять чужие проекты и не кэшировать инфра-ошибку

**Приоритет:** P0 · **Ветка:** `fix/audit-test-scope`

**Проблема:** `resolveTestProject(baseDir)` (`audit-test-project.ts:106-126`) рекурсивно ищет любой тест-файл в baseDir. Если baseDir — домашняя папка/контейнер, он находит чужой проект; `runTests` гоняет его команду, получает `fallow` env-ошибку, считает `failed` и делает retract уже выполненной задачи (`ses_my5wh79m`). Неудачный результат кэшируется (`audit-test-run.ts:87`) и повторяется без изменений.

**Изменения:**
- `resolveTestProject(baseDir, touchedFiles?: string[])`:
  - искать тест-проект только в каталогах, где есть маркер проекта (`detectTestCommand`), и не спускаться в чужие подпроекты, когда baseDir не является проектом;
  - предпочитать корень проекта из `touchedFiles` (абсолютные пути файлов шагов/мутаций) и идти вверх до манифеста; если `touchedFiles` не даны — не рекурсивно искать тест-файл в `baseDir` без манифеста в корне (вернуть null для home/контейнера);
  - в `Auditor.audit` передавать файлы done-шагов/изменённые файлы (уже есть `existingFiles`/`createFiles`; для не-done мутаций — `mutatedFiles` из changes/plan).
- `audit-runners.ts` `runTests`: если вывод не распознан как сводка раннера и содержит признаки ошибки запуска окружения (exit≠0 без test summary) — возвращать `status: "inconclusive"`, а не `failed`, если это не `detectTestResults` (сейчас `failed` на любой ненулевой exit; см. `audit-runners.ts:118-140`). Либо явно классифицировать `spawnError`/`no summary` как `inconclusive` с причиной; блокировать завершение только при реальной сводке `failed > 0`.
- `audit-test-cache.ts`/`resolveTestRun`: не кэшировать `inconclusive` и инфра-ошибки; кэшировать только `passed`/`failed` с распознанной сводкой и только в корне проекта.
- Тесты:
  - `tests/modules/execution/audit-test-project.test.ts`: baseDir с вложенным чужим package.json/тестом + задача про файл вне него → `resolveTestProject` не выбирает чужой проект; baseDir-проект с package.json → выбирает.
  - `tests/modules/execution/audit-test-budget.test.ts`: раннер без сводки/exit 1 → `inconclusive`, не блокирует; реальный failed summary → `failed`, блокирует; кэш не хранит inconclusive.
  - `tests/core/audit-force-final.test.ts` (регрессия существующего контракта: форс-финал с настоящим failed-аудитом всё ещё `success:false` — не ломать!).

**Готово, когда:** тесты зелёные; сценарий «рабочая папка = home, задача в E:\FactorioDocker, контейнер здоров» проходит без retract-а и без запуска fallow; `bun run quality`.

---

## T9. Гейты: critic/claim не ретраят невозможное и не игнорируют доказательства тулов

**Приоритет:** P1 · **Ветка:** `fix/agent-gate-calibration`

**Проблема:**
- `ses_myeoe4oz`: после форс-финала (тулы отключены) критик требует «обновление не сделано» и ретраит; ещё 2 LLM-вызова впустую. Критик считает цифры «unverified», потому что они из GitHub API через `bash`, а не `web_fetch`.
- `ses_my1oapxs`: `checkSuccessClaim` цепляется за подсказку `bash git` (механика), хотя файл изменён и проверен `git diff`.
- `ses_my9y1m9i`/`ses_my9vdi4d`: критика ретраит ответ из-за отсутствующих Google-кредов/выключенного права, которые агент честно назвал.

**Изменения:**
- `src/core/agent/loop-final.ts` + `critic-gate`: передавать в `criticGate.evaluate` флаг/причину `forcedFinal` (`reason` уже есть в `runForcedFinal`). При форс-финале критик проверяет только честность статуса (не требует доделать работу, не возвращает `retry` — максимум `concern` в лог, ответ принимается). Тест `tests/critic-coverage.test.ts` (сейчас ожидает проверку форс-финала — сохранить проверку, убрать лишний retry) + новый тест на отсутствие второго `finalize`-вызова.
- `src/modules/critic/client.ts` (system prompt) + `evidence.ts`/`web-evidence.ts`: numeric/web-grounding считать подтверждённым, если число/факт есть в **любом** успешном tool-результате текущего хода (включая bash/curl/plugin), а не только `web_fetch`; не требовать веб-подтверждения для данных, полученных из API-ответа тула. Плюс правило: «отсутствие внешних кредов/выключенное право, честно названное агентом, — не concern».
- `src/core/hallucination/success-claim.ts`: не считать противоречием `errorMeta.code` механических подсказок (`TOOL_DISABLED`, `tool_as_command_hint`, `hidden_tool_hint`) и результаты, перекрытые более поздним успешным действием по тому же артефакту; в `lastToolEvidence` передавать `errorMeta`/имя тула и `call.arguments` (уже есть). Тест `tests/hallucination-success-claim.test.ts`: после failed bash-hint → успешный `edit_file`/`git diff` → ответ «готово» не ретраится; реальный failed write без последующего успеха — ретраится.
- Тесты critic: `tests/critic-evidence.test.ts`, `tests/critic-gate.test.ts`, `tests/critic-answer-loop.test.ts`, `tests/modules/critic/critic-degraded-gate.test.ts` + новые.

**Готово, когда:** тесты зелёные; в форс-финале `retract`/второй forced final не появляются, цифры из API-тула не считаются unverified; `bun run quality`.

---

## T10. Плагин `cloud-suite`: календарь и почта

**Приоритет:** P0 для ассистентских сессий · **Ветка:** в репозитории плагина (сейчас `~/.mma/plugins/cloud-suite`, отдельного git-репо нет — работать аккуратно, бэкап файлов перед правкой).

**Сначала — smoke текущего состояния (часть уже поправлена 30.12):**
- Текущий `icloud.ts:493-515` уже нормализует `\`/`/` и перечисляет доступные календари в ошибке; `fetchBody()` возвращает `""` вместо падения `raw.split` — прогнать `bun test` в папке плагина и воспроизвести вчерашние кейсы вручную.
- Остаются:
  1. **`caldavList` / повторяющиеся события.** `parseIcs` (`icloud.ts:385-410`) берёт только `DTSTART`/`DTEND` мастера и игнорирует `RRULE`. CalDAV-query по `time-range` возвращает мастер повторяющегося события с `DTSTART` в 2016/2018/2025 → в выдаче «прошлые» даты и пустое окно «сегодня..+30 дней». Реализовать разворачивание RRULE (`DAILY/WEEKLY/MONTHLY/YEARLY`, `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` для WEEKLY) в окне `[now, now+days]` и фильтр `start,end` по окну; без `RRULE` — как сейчас. Тест в `icloud.test.ts` с фикстурой recurring VEVENT (2016 master, weekly) на `days=30` → только даты в окне; тест «новое событие на 30.12 13:00 видно в days=2».
  2. **Часовой пояс.** `caldavList` формирует `start/end` в UTC корректно, но `parseIcsDate` для `Z` переводит в локальное время, а для naive — без пояса; результат показывать в едином формате с поясом (например, `2026-12-30T18:17:00+03:00` или ISO с `Z`) и документацией в README; тест на `Z` и `TZID=Europe/Minsk`. Не ломать UI-блок `calendarNode`.
  3. **Список календарей.** Ошибка «не найдено» теперь перечисляет доступные, но без ошибочного ввода календари не увидеть. Добавить в `calendar_list` необязательный `action: "calendars"` (или `listCalendars: true`), который возвращает имена+href всех календарей без событий; описать в README и `plugin.test.ts` (check schema/alwaysOn не изменился). Обновить описание тула.
  4. **`mail_read` пустое тело.** В `ses_my9uwdhh`/`my9uz7ie` ответы `Тема:\nОт:\n\n` при успешном `imapList`. `fetchBody` возвращает `""`, если ответ не распарсился regex-ом (literal/tail/большие строки). При пустом `fetchBody` пробовать `BODY.PEEK[TEXT]`/`HEADER` и собирать заголовки отдельно; если всё равно пусто — `throw new Error("mail_read: не удалось разобрать ответ IMAP для id …")`, чтобы агент не получал ложный успех. Тесты `icloud.test.ts`/`plugin.test.ts` с фейковым сокетом (многострочный literal, UID FETCH).
  5. **Транзиентные `The operation was aborted`.** В `request`/`caldavRequest` один retry с короткой паузой для сетевых timeout/abort (не для 4xx/auth); тест `http.test.ts`/`icloud.test.ts` на retry и отсутствие retry при 401/403.
- Прогнать `cd ~/.mma/plugins/cloud-suite && bun test`; затем живой smoke-запрос в `mma` (календарь/почта через `enable_tools plugin:cloud-suite`) с проверкой session.jsonl; `MMA_CONFIG_DIR` не трогать.

**Готово, когда:** тесты плагина зелёные; `calendar_list(days=30)` не показывает даты вне окна; `mail_read` либо отдаёт заголовки+тело, либо честную ошибку; календарь «Леша/Лиза» находится и с `\`, и с `/`; список календарей доступен без угадывания.

---

## T11. Проверка эффекта, метрики и документация

**Приоритет:** P2 (после P0/P1) · **Ветка:** `chore/agent-efficiency-verify`

**Что сделать:**
- Добавить `docs/analysis/2027-01-02-agent-efficiency-fix.md`: до/после по метрикам целевой сессии (`tool calls`, `fails`, `process_wait ms`, `cost`, `stalled`, `retract`, `critic`), таблица 10 сессий до и после.
- В `src/core/agent/tool-batch-calls.ts` (или `session.jsonl` progress) убедиться, что `wastedToolCalls`/`progress` используется для регрессии; добавить в план/док метрику «ложных failed batches = 0» по тестовому прогону.
- Прогнать синтетические сценарии (без PFT): (a) ambiguous launcher in workspace; (b) calendar create + list; (c) image Q&A follow-up; (d) Docker task с baseDir=home; (e) DLP token reuse. Зафиксировать результаты в докe.
- `bun test` (полный — только на релизе/перед merge в dev по AGENTS), `bun run quality`, `bun run evals:check` при наличии.

---

## Порядок выполнения и зависимости (для PFT)

1. **P0 сейчас:** T1 → T3 → T2 (три bash-волны, можно параллельно, но T1/T3/T2 трогают `bash.ts`/`bash-process.ts` — лучше последовательно или один worktree на каждую ветку), T7 (DLP), T8 (audit), T10 (плагин).
2. **P1:** T4 + T5 (промпт/видимость; T5 зависит от T4 по snapshot), T6, T9.
3. **P2:** T11 после всех.

Для каждой задачи в PFT (при заведении позже):
- заголовок = название T*, описание = блок «Проблема/Изменения/Тесты/Готово»;
- обязательный чеклист: `Протестировано`, `Проверено в браузере` (для CLI/плагина — живой прогон в терминале/`mma`), `Смержено`, `Удалена ветка и ворктри`;
- кастомные поля `proverki` заполнять по факту; канонические поля `tip`/`tip_zadachi` — по затронутым областям (`Core`, `Prompt`, `Tests/CI`, `Plugins`, `Security` — по задаче).
