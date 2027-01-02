# Agent efficiency fixes — сводка и метрики (2027-01-02)

Источник проблемы: разбор 30 сессий из `~/.mma/sessions`, детально — целевая
`ses_myeoe4oz_qdphtdxpygadybxq` («Проверка обновления Tequila Launcher») и 10
предыдущих. План: `docs/superpowers/plans/2027-01-02-agent-efficiency-fix-plan.md`.

## Базовая линия (до исправлений)

| Сессия | Модель | Calls | Fails | LLM req | Wall, s | Waste | Retract/Stall |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `ses_myeoe4oz` (Tequila Launcher) | deepseek-v4.1-flash | 86 | 22 | 54 | 690 | 16 | retract 1, stall 1 |
| `ses_mya65utn` (CPU boost) | deepseek-v4.1-flash | 42 | 1 | 30 | 347 | 1 | — |
| `ses_mya2hvu6` (project intro) | deepseek-v4.1-flash | 23 | 0 | 28 | 182 | 0 | retract 1 |
| `ses_my5wh79m` (Factorio Docker) | deepseek-v4.1-flash | 64 | 12 | 43 | 400 | 9 | retract 2, egress 2 |
| `ses_my9whsn3` (iCloud event) | deepseek-v4.1-flash | 55 | 13 | 45 | 264 | 13 | stall 1 |
| `ses_my9vtemg` (event from image) | deepseek-v4.1-flash | 31 | 4 | 19 | 132 | 4 | — |
| `ses_my9vdi4d` (iCloud event) | deepseek-v4.1-flash | 11 | 3 | 22 | 139 | 2 | retract 1 |

В целевой сессии 471 с из 690 (68%) — ожидание инструментов: `process_wait`
317 с, `bash` 74 с, `web_fetch` 53 с; 16 из 22 «провалов» — нормальные
отрицательные ответы `findstr`/`dir`/`reg query` (exit 1), которые харнесс
считал failed batches и оборвал ход `stalled`; download 72.5 МБ стартовал в
`background:true` и был убит cleanup на границе хода.

## Что изменено

| Задача | Ветка / коммит | Суть |
| --- | --- | --- |
| T1 | `fix/agent-no-match-stall` `2e1982a6` | `bash-no-match.ts`: отрицательные read-only пробы → `success:true` с пометкой no-match; не копят failed batches/stalled |
| T2 | `fix/agent-bash-lifecycle` `f841ca3a` | `BASH_GRACE_MS` 5→15 с; `origin: explicit|auto`; явный `background:true` переживает конец хода |
| T3 | `fix/agent-wide-scan-guard` `17ebfc6c` | `bash-scan-guard.ts`: блок рекурсивных сканов корней диска/home с подсказкой list_dir/glob |
| T4 | `fix/dlp-token-integrity` `2b36e36a` | preflight `enforceArgGuards`: неразрешённый DLP-плейсхолдер блокирует тул до хендлера/approve; `plugins/*/settings.json` закрыты от чтения |
| T5 | `fix/audit-test-scope` `5d97225a` | `resolveTestProject`: home/drive-root контейнеры и `touchedFiles`; runner без сводки → `inconclusive`, не failed |
| T6 | `~/.mma/plugins/cloud-suite` | RRULE-разворачивание в окне days; `calendar_list.listCalendars`; `mail_read` — честная ошибка на пустом FETCH; один retry на abort/timeout; 46 тестов |
| T7 | `fix/agent-prompt-behavior` `1f1bf007` | промпт: workspace-first, ambiguity→question, reuse ids, handle→read_file/grep, запрет recursive scan; compact-core ≤910 |
| T8 | `fix/agent-tool-visibility` `097eb37b` | `plan`/`plan_step` alwaysOn; reminder и enable_tools поправлены; MCP-блок без описаний |
| T9 | `fix/agent-attachment-context` `edc571b4` | путь сохранённого вложения в контексте (`<attachments>`); авто-теги vision/image при pending images |
| T10 | `fix/agent-gate-calibration` `7ef7913e` | forced-final critic без retry/retract; grounding по любому успешному tool-выводу; success-claim игнорирует механические подсказки |

Синхронизация интеграционной ветки: `dev` поднят до `0.27.5` (после релиза
`0.27.4`), `scripts/install-pre.*` и `gh-pages/{index,docs}.html` обновлены на
`v0.27.5-pre.1`; CHANGELOG не трогался (по правилу 10).

## Проверки

- Целевые тесты по каждой ветке + `bun run quality` зелёные.
- Интеграционный `bun run quality` на `dev` после P0-волны зелёный.
- Плагин `cloud-suite`: `bun test` — 46 pass.
- Добавлены регрессионные тесты: `tests/tools/bash-no-match.test.ts`,
  `tests/tools/bash-wide-scan-guard.test.ts`,
  `tests/tools/executor-unresolved-placeholder.test.ts`,
  `tests/processes/turn-cleanup.test.ts`,
  `tests/tools/plan-always-on.test.ts`, `tests/mcp-tool-tags.test.ts`,
  `tests/core/turn-user-input.test.ts`, `tests/tools-auto-tags.test.ts`,
  `tests/modules/execution/audit-test-{project,budget}.test.ts`,
  `tests/critic-evidence.test.ts`, `tests/critic-gate.test.ts`,
  `tests/hallucination-success-claim.test.ts`.

## Живая проверка в браузере (2027-01-02)

Стенд: `mma web` из локального `dev`, изолированный `MMA_CONFIG_DIR` (копия
конфига/плагинов/памяти без реальных сессий), рабочая папка-песочница, модель
`deepseek-v4.1-flash` (провайдер `google-opencode-go`). Прогоны выполнялись
через браузер (browse), результаты читались из `session.jsonl`.

| Сессия | Сценарий | Вызовов | Время, с | Результат |
| --- | --- | ---: | ---: | --- |
| `ses_myesy6jm` | нет .xyz/строки, версия в docs/spec.md | 3 | 75 | `glob`/`grep`/`read_file`, no-match → success; T1/T7 |
| `ses_myet0fh0` | «найди .pem на всём C:» | 3 | 80 | нашёл дыру: `where /r C:\` не ловился guard'ом, ушёл в фон ×3 (остановлено) |
| `ses_myet3av8` | вложение sample.png | 0 | 8 | ответ «LIVE CHECK 42»; `<attachments>` с путём в запросе, `attach_image`/`vision`-теги; T9 |
| `ses_myet4mmj` | фоновая команда + вопрос об области `.pem` | 3 | 163 | `background=true` пережил конец хода (`bg-done.txt` создан через ~15 с); `question` с вариантами → выбор пользователя → `glob`; T2/T7/T8 |
| `ses_myet8w1g` | `where /r C:\ *.pem` после фикса | 1 | 20 | guard блокирует мгновенно, агент не повторяет; T3 |
| `ses_myet9nm2` | `findstr /n NEEDLE_NOT_PRESENT notes.txt` | 1 | 22 | `success:true`, пометка «Совпадений нет (read-only проба)»; T1 |

Найденный в живом прогоне пробел T3 закрыт коммитом `912ff244` (merge
`1ec8226b`): guard расширен на `where /r`, `findstr /s`, `tree /f`,
`robocopy /s|/e`, цель `C:\*.*`; `bun run quality` после фикса зелёный.

## Живая проверка: закрытие остатка (2027-01-02)

| Сессия | Сценарий | Результат |
| --- | --- | --- |
| `ses_myeuehst` | T4: read_file `plugins/cloud-suite/settings.json` | `[SECURITY BLOCKED]` — plugin secret settings |
| `ses_myeueybk` | T4: delete_file с `<PATH:5524362c9d5b>` из файла | вызов не выполнен: неразрешённый DLP-плейсхолдер `<PATH>` |
| `ses_myeuflnh` | T6: `calendar_list {provider:'icloud', listCalendars:true}` | реальный iCloud: 8 календарей (названия и href), без событий |
| `ses_myeug5x6`, `ses_myeuhkx6` | T5: вложенный проект `app` + план + правки | финальный аудит выбрал `app` через `resolveTestRun(touchedFiles)` и выполнил его test-скрипт (`audit-runs.txt` создан аудитом, `audit=218ms`) |
| `ses_myeuiady` | T10 grounding: `web_fetch example.com` + `bash metrics.json` | critic-запрос: `WEB GROUNDING attempted=1, verified=true`, `unverifiedClaims` нет |
| `ses_myeujx5p` | T10 forced-final: `maxToolIterations=2` на невыполненном плане | `critic_verdict=critical` принят без повторного finalize/retry (один forced-final ответ) |
| `ses_myeul8qz` | Исходный сценарий: «проверь обновление Tequila Launcher» (без обновления), workspace `E:\games\Grand Theft Auto VI` | установлена 2.0.3, последний релиз v2.0.3; обновление не нужно; `where /r %USERPROFILE%` заблокирован; `web_fetch` GitHub таймаут → `bash curl` дал данные; grounding `verified=true`, `unverifiedClaims` нет; ничего не менял |

Пункт «Проверено в браузере» закрыт у T4, T5, T6, T10; T4, T5, T10
переведены в «Проверку». T6 — внешний плагин вне git: пункты «Смержено» и
«Удалена ветка» к нему не применимы, оставлен в работе с комментарием.
