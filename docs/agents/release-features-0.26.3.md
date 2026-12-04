# Новые фичи 0.26.3

**Дата:** 2026-12-04 · **Scope:** `git diff v0.26.2..dev` (199 коммитов, 564 файла).
«Живо» — проверено в браузере/CLI/сервисе в изолированном окружении или зафиксировано в press-f-tasks.

## CLI · ядро · сборка · сервис

| Область | Фича | Что может пользователь | Коммит | Тесты | Живо |
|---|---|---|---|---|---|
| CLI | `mma harness show / diff / validate` | Посмотреть реальный system + схемы тулов + параметры прогона, сравнить две сессии, провалиться на битом харнессе; `validate` в `quality` | `00b79deb`, `04f2d193`, `140ce15d` | `tests/harness/*` | да (CLI) |
| Наблюдаемость | `purpose` в `llm_request` | Основной вызов агента выбирается по контракту, а не по длине промпта | `c6f108eb` | `tests/llm/request-snapshot.test.ts` | — |
| Build/CLI | `mma build describe / validate / apply / rollback` | Инспектировать `.mma/build.yaml`, применять слои конфига с происхождением и откатывать снимок | `323326f1`, `b8ca4e9d` | `tests/build/*`, `tests/config/profile-apply-rollback.test.ts` | да (describe) |
| Build | Edition-наборы и `build:edition` | Манифест выбирает модули/тулы/плагины/команды; core-only артефакт с `edition.json` и digest | `1fc90266`, `d7f71552` | `tests/arch/edition-sets.test.ts`, `tests/build/edition-release.test.ts` | — |
| Build/безопасность | Подписанная managed-политика | Ed25519-политика с TTL, allow/deny тулов и моделей; при подмене — read-only fail closed | `33d6d6e7` | `tests/build/policy.test.ts`, `tests/tools/managed-policy.test.ts` | — |
| Build/логи | `build_applied`, `build_rolled_back` | Видеть применение/откат профиля в `session.jsonl` без секретов | `33d6d6e7` | `tests/build/build-events.test.ts`, `tests/replay/build-events.test.ts` | — |
| Service | Tier/scopes из подписанного principal | `mma serve` проверяет HMAC-токен и права по маршрутам, 401/403 с аудитом | `99083a8f` | `tests/service/tenant-authz.test.ts` | да (`/v1/ready`) |
| Service | Истечение/questions eviction | Просроченный интерактивный вопрос больше не блокирует задачу | `65329f2f` | `tests/service/question-expiry-signal.test.ts` | — |
| CLI | Интерактивный `/config` pager | Листание ↑↓/PgUp/PgDn/Home/End, выход q/Esc/Enter; не-TTY фолбэк | `b1570e05` | `tests/cli/config-pager.test.ts` | PFT |
| CLI | Чистый JSON stdout | `mma -j` отдаёт только JSON, логи уходят в stderr | `821e2da5` | `tests/output/cli-json-stdout.test.ts` | PFT |
| Провайдеры | Strata | Первоклассный локальный провайдер с иконкой в пикере | `ad1db078` | `tests/providers-strata.test.ts` | PFT |
| Агент | Mid-turn steering | Сообщение во время хода видно сразу и подмешивается в текущий ход; inbox с лимитами и fallback в очередь | `a3cd463b` и др. | `tests/core/steer-*.test.ts`, `tests/webui-steer-*.test.ts` | да |
| Наблюдаемость | W5/W6-сигналы | Честные `module_degraded`/`config_degraded`/`context_degraded` в логах и Trace | `65329f2f`, `42a15fd3` | `tests/**/*-signal.test.ts` | — |
| Контекст | Auto-resize окна | Если проба нашла большее окно, оно применяется внутри сессии | `05f126d4` | `tests/core/bootstrap-probe-apply.test.ts` | — |

## Web UI

| Область | Фича | Что может пользователь | Коммит | Тесты | Живо |
|---|---|---|---|---|---|
| Чат/плагины | `ctx.webUi` блоки | Плагин рисует текст, карточки, таблицы, callout'ы, прогресс и действия в ленте; блоки переживают reload | `d1703ad4`, `1aaf26dd` | `tests/webui-ui-block-*.test.ts` | да |
| Чат/плагины | Один блок на ход + тоггл | Остальные блоки спрятаны за «N блоков», состояние из истории | `ca609825`, `5e7685ae` | `tests/webui-ui-block-final-dom.test.ts` | да |
| Плагины/примеры | Weather widget + UI из хуков и `define_capability` | Готовый пример карточек погоды и UI от тулов | `81500403` | `tests/plugins/web-ui-bridge.test.ts` | да (bridge) |
| Композер | Очередь в чате | Отложенное сообщение видно в транскрипте со стабильным id, снимок после reconnect | `ea860f04` | `tests/webui-queue-*.test.ts` | да |
| Композер | Режимы `strip` / `steer` | Переключатель в строке подсказки: в очередь или в текущий ответ | `883a4e3a`, `a3cd463b` | `tests/webui-send-mode-migration.test.ts` | да |
| Сайдбар | Processes tab + popup | Список фоновых процессов, время/статус, живой вывод и kill | `984af99f`, `a73e5c74` | `tests/webui-process-*.test.ts` | да (пустое состояние) |
| Changes | Git-действия | stage/unstage/discard/commit из браузера через двухшаговое подтверждение | `2b4066c7` | `tests/modules/webui/git-actions-api.test.ts` | да (stage) |
| Лента | Группы шагов, карточка субагента | Свёрнутые суммарии, карточки делегирования, мобильный хедер | `1bf120ed`, `cad7eb75`, `ccc14b24` | `tests/webui-group-*.test.ts`, `tests/webui-subagent-*.test.ts` | — |
| Игры | Match3 «Три в ряд» | Свапы, каскады, спецфишки, комбо, звук, маскот, рекорд | `4782da9e` … `bf35deb4` | `tests/webui-match3*.test.ts` | да |
| Настройки | Edition-панели | Список панелей фильтруется по edition, пустой allowlist fail closed, поиск только по видимым | `ac0019b1` | `tests/webui-edition-panels*.test.ts` | да |
| Настройки | `dev #hash` в «О программе» | Та же метка dev-сборки, что в футере, с tooltip | `ac0019b1` | `tests/webui-about-dev.test.ts` | да |
| Настройки | `service.authz.enforce` | Тумблер enforcement'а principal-прав | `99083a8f` | `tests/service/tenant-authz.test.ts` | — |
| Вкладки | Middle-click close | Закрытие вкладки сессии средней кнопкой | `4f50384e` | `tests/webui-tab-middle-close-dom.test.ts` | PFT |

## Документы (уже в секции 0.26.3 changelog)

| Фича | Что даёт | Коммит | Тесты | Живо |
|---|---|---|---|---|
| Cite страниц PDF `p.N` | Ответ может сослаться на страницу | `f1b0aa14` | `tests/documents/*` | PFT |
| `pages:<from>-<to>` | Доступен «хвост» PDF больше `MAX_PAGES` | `4b41d36d` | `tests/documents/pdf-pages.test.ts` | PFT |
| Фоновая индексация | 50+ документов индексируются без блокировки хода | `cf7b2da9`, `6d88d33f` | `tests/documents/*` | PFT |
| BM25 + RU/EN стемминг | «договоры» находит «договор», имя файла только tie-break | `7ab6c756` | `tests/documents/*` | PFT |
| `meta.degraded` + `section:<title>` | Честная деградация почти-сканов, чтение по закладкам | `613614d7`, `69bf4627` | `tests/documents/*` | PFT |

**Удалено:** встроенный плагин `angular11` больше не поставляется (`ecd9aa49`).

Исправления (EADDRINUSE, DLP, bash workdir, LSP/MCP, read-error и т.п.) в таблицу не включены по правилу «без подробностей по исправлению багов».

## Результаты живой проверки

Прогон 2026-12-04 в изолированном `MMA_CONFIG_DIR` и temp-workspace. Версия в баннере `mma 0.26.3` совпадает с `package.json`.

### `mma web` (порт 4340, провайдер opencode-go / hy4-flash)

| Фича | Результат | Доказательство |
|---|---|---|
| Boot, провайдер/модель, консоль | PASS | `провайдер: opencode-go`, `модель: hy4-flash`, `mma 0.26.3`; 0 ошибок/варнингов в консоли страницы |
| `dev #hash` в «О программе» | PASS | `<span class="dev-badge" title="локальная dev-сборка (запуск из src/)">dev #5fbc0</span>` |
| Переключатель режима отправки | PASS | «в очередь» → «в ход», `aria-pressed=false→true` |
| Очередь в чате | PASS | `POST /api/message` → 202, `.queue-item` виден во время хода, после `turn_end` скрыт и выполнен следующим ходом |
| Mid-turn steering | PASS | `display:"steer"` → 202 `steered:true`, блок `[data-steer-id]` сразу, `session.jsonl`: `steered:true`, `steerId:"stmx8qsw3ux47a"` |
| Plugin UI-блоки | PASS | 4 `.ublock` за ход, действие `details` обновило текст блока, изменение пережило reload (8 блоков) |
| Один блок на ход + тоггл | PASS | «↳ 3 блока · показать» → `.ublock-rest` открывается/закрывается |
| Processes tab + popup | PASS | пустое состояние; после фонового `Start-Sleep 18` — строка с pid/длительностью, popup с «WAIT_DONE», exit code 0 |
| Git-действия в Changes | PASS | `approve` 200 → `action` 200, `git status` → `A demo.txt`, UI обновился |
| Git unstage | FAIL (фикстура) | `action` 500 `git_failed: could not resolve HEAD` — в temp-репозитории нет ни одного коммита; не регрессия UI |
| Match3 | PASS | score `0→30`, ходы `20→19`, `localStorage["mma-match3-best"]="30"`, рекорд сохранён после reload |
| Edition-панели: без манифеста | PASS | `editionPanels` отсутствует, 14/15 пунктов меню видимы |
| Edition-панели: fail closed | PASS | с `.mma/build.yaml`: `editionPanels: []`, 0/15 панелей; после удаления манифеста картина исходная |
| Иконка Strata | PASS | `svg.provider-icon-strata` в пикере провайдеров |
| Средняя кнопка закрытия вкладки | PASS | 2 `.stab` → 1, URL переключился |
| Files/поиск | PASS | `GET /api/search?q=demo` → 200, дерево отфильтровано |

### `mma` CLI (изолированный конфиг, `-d temp-workspace`)

| Фича | Результат | Доказательство |
|---|---|---|
| `mma harness validate` | PASS | работает, `ok tools.schema 15/15`, `ok config.keys 212`; exit 1 — ожидаемый fail по бюджету/AGENTS.md |
| `mma harness show --json` | PASS | `"schema":"mma.harness/1"`, `source.kind:"live"` |
| `mma harness diff` | PASS | `system changed … → …`, `identical:false`, `mma.harnessDiff/1` |
| `mma build describe / validate` | PASS | валидный манифест → ok; `invalid-schema.yaml` → failed с причинами |
| `mma build apply / rollback` | PASS | revision `sha256:07a17d00…` → rollback `sha256:2319aadc…`; события `build_applied`/`build_rolled_back` в логе |
| `/config` без TTY | PASS | `page 1 of 6 - next: /config page 2`, без ожидания клавиш |
| `mma -j config show` | PASS | stdout валидный JSON, в нём нет INFO/WARN |
| `mma plugins list / model list` | PASS | плагины и активная модель перечислены (перечисление моделей PrestoOffline — endpoint был недоступен) |
| Managed policy | PASS | `not-allowed` → exit 1; `read-only` → `(read-only)` exit 1; разрешённая модель → exit 0 |
| PDF `p.N` | PASS | `doc.pdf:Second (p.2) - Beta needle` |
| `section:<title>` | PASS | `document_read section:Second` → `# Second` |
| `pages:<from>-<to>` > MAX_PAGES | PASS | `long.pdf pages:205-205` → `# Tail marker 205` |
| BM25 RU/EN | PASS | `договоры` → singular `Договор`; `containers` → `container` |
| Фоновая индексация | PASS | `55 документов` за 60 мс, затем `55 из 55, 55 чанков` |
| `meta.degraded` | PASS | `деградация: текст есть только на 1 из 10 страниц` |
| Strata в провайдерах | PASS | `Strata (openai-compat) http://127.0.0.1:8092/v1` |

### Замечания по проверке

- Web: все проверки PASS, кроме опционального unstage в репозитории без коммитов (причина — `git reset HEAD`, не UI).
- CLI: `harness validate` и `harness show --json` завершаются с exit 1 по ожидаемым причинам (бюджет промпта / отсутствие `llm_request` в live-источнике); контракт вывода корректный.
- Обнаружена и исправлена изоляционная проблема: REPL писал историю в хардкодный `~/.mma/repl-history`, игнорируя `MMA_CONFIG_DIR`. `src/cli/main.ts` теперь передаёт `join(configDir, "repl-history")`; интеграционный тест `tests/cli/repl-history-config-dir.test.ts` подтверждает запись внутрь temp config dir и неизменность реального `~/.mma/repl-history` (задача `CS11ZT`).
