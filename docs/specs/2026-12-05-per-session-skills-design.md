# По-сессионные скиллы: выделение модуля и изоляция состояния

**Дата:** 2026-12-05
**Ветка:** `feat/per-session-skills` (от `dev`)
**Тип:** изменение контракта (SSE `skills`, REST `GET /api/skills` и `/v1/host/skills`, API `WebSkillsModule`)
**Задача:** BAVA45; продолжение HYTGW2 (`unload_skill`)
**Отменяет:** `docs/specs/2026-11-11-webui-skills-indicator-design.md` (п. 2 и §3 прямо запрещали per-session)

---

## 1. Проблема

`SkillsModule` создаётся один раз на процесс (`workspace-phase.ts:172`) и передаётся **по ссылке**
в каждый раннер (`bootstrap.ts:291` → `session-runner.ts:93,201` → `webui/module.ts:180-181`).
Тулы `load_skill`/`unload_skill` замыкаются на нём при регистрации (`tools/index.ts:172-173`).
Поэтому `loadedSkills`, `currentTokens` и `loadedEvents` общие: загрузка или выгрузка скилла в
сессии A меняет `[Loaded Skills]` и бюджет сессии B на её следующем ходе. В REPL/one-shot это
незаметно (одна сессия на процесс), но в `mma web` / `mma serve` с параллельными сессиями
поведение неожиданно для пользователя.

Это **задача о времени жизни состояния**, а не о владении тулов. Перенос владения от `core`
к модулю — отдельная необязательная волна.

## 2. Цели / не-цели

- Загруженные скиллы, их токены и события изменения — **на сессию**.
- Каталог доступных скиллов, источники, `skills-usage.json`, `budgetOf`, `catalogLimit`,
  `health()` и rescan каталога остаются **процессными**.
- `skills.budget` — процессная политика; нового ключа конфига и миграции нет.
- `session.jsonl` не меняется: новых типов событий нет, автозагрузка по-прежнему пишет
  `directive` через существующий путь.
- Enforcement не меняется: тулы объявляют `security: { caps: [] }`, `ToolExecutor.execute()`
  остаётся единственной точкой.
- НЕ делаем: изоляцию по сессиям для `SkillUsage` (это кросс-сессионная статистика, top-10
  каталога переживает рестарт), per-session конфиг, перенос владения тулов в первой поставке.

## 3. Разделение состояния

| Процесс (шаблон) | Сессия (форк) |
|---|---|
| `availableSkills`, `sources`, `usage`, `budgetOf`, `catalogLimit` | `loadedSkills: Map` |
| `lastReloadError`, `health()`, `reload()` каталога | `currentTokens` |
| `hasAny()`, `getAvailable()`, `findByName()`, `search()`, `getCatalogBlock()` | `loadedEvents`, `getPlugin()` |

`SkillsTemplate` владеет общим каталогом и раздаёт `fork()` — новый `SkillsModule` с теми же
ссылками на каталог/usage/бюджет, но свежими `loadedSkills`/`currentTokens`/`loadedEvents`.
Образец — `new SessionModule(pinned)` в `session-runner.ts:196` и `SessionManager.forkPinned`
(`session/manager.ts:195-214`).

### 3.1 Распространение `reload()`

Rescan каталога — процессная операция. Уже загруженные скиллы в живых сессиях, чьи файлы
исчезли, должны вычищаться. Решение: общий объект каталога с `generation`; форк на чтении
(`getLoaded`, `getBudget`, `getPromptBlocks`, `loadByName`, `unload`) сверяет generation и
лениво удаляет исчезнувшие скиллы, пересчитывая `currentTokens`. Реестр форков не ведём —
нет утечек и очистки при `dispose()`.

## 4. Точки привязки

1. **`ToolContext.skillsModule`** — новый узкий порт рядом с `approvals`/`sessionManager`.
   Ставится в `createToolContext` (главный агент/REPL) и в `buildRunnerToolCtx` (раннер сессии).
   Хендлеры `load-skill.ts`/`unload-skill.ts` читают `ctx.skillsModule`, замыкание фабрики
   остаётся фолбэком для прямых вызовов в тестах. Реестр тулов не меняется: `clone()` уже
   требует ctx-чистых хендлеров (`registry.ts:38-46`), `ToolExecutor.fork()` даёт сабагентам
   модуль родительской сессии по ссылке (осознанное решение, покрыть тестом).
2. **`runnerSkills = template.fork()`** в `createSessionRunnerFactory` — в
   `buildRunnerDynamicBlocks` (вместо общего `skillsModule`) и в `buildRunnerToolCtx`.
   `prompt-phase.ts:95` уже перечитывает блоки каждый ход, правка промпт-фазы не нужна.
3. **Per-session плагин**: добавить `skills` в `RUNNER_EXCLUDED_PLUGINS`
   (`session-runner-scope.ts:40`) и зарегистрировать `runnerSkills.getPlugin()` в раннере
   (сохранив `system=true`), иначе `onBeforeThink` продолжит мутировать глобальный инстанс.

## 5. Изменяемые публичные контракты

| Контракт | Где | Изменение |
|---|---|---|
| SSE `skills` | `skills-events.ts:17-36`, `server.ts:76-78`, `sse.ts:238-247` | payload получает `sessionId`; событие переходит из глобальной маршрутизации в сессионную; клиент фильтрует по `session.activeSessionId`. Приветствие шлёт по одному событию на известную сессию. |
| `WebSkillsModule` | `state-contracts.ts:88-95` | `getLoaded(sessionId?)`, `onChange(cb(loaded, sessionId))`; `getAvailable()` остаётся глобальным. |
| `GET /api/skills` | `settings-api-plugins.ts:13-28`, `daemon-api-routes.ts:112-114` | опциональный `?sessionId=`; без него — каталог без флага `enabled`. |
| `GET /v1/host/skills` | `host-settings.ts:110-134` | то же правило; два эндпоинта не расходятся. |

`GET /api/skills` в панели настроек переопределяется как **глобальный каталог discoveries**
(без `enabled`) — загруженное состояние живёт в индикаторе композера.

Не контракт: `skills.budget`, `skills-usage.json`, `session.jsonl`, вывод `/skill`
(`sessionId` уже в `CommandCtx`), текст тула (моделевидимая строка, но требует проверки
harness-снимка).

## 6. Волны и доказательства

0. **Спека** — этот файл; старая спека удаляется, `docs/specs/README.md` обновляется.
1. **Шаблон и форк без изменения поведения** — `SkillsTemplate`/`createSkillsModule`;
   `BootstrapResult.skillsModule` пока один. Тест: два инстанса из одного шаблона изолированы
   по `loaded`, но делят `SkillUsage`.
2. **Раннер** — `skills.perSession` (на переходе `false`, после волны 4 `true`), форк, ctx-шов, промпт-блоки, плагин.
   Тест: два раннера из одного шаблона — загрузка в A не видна в B; при флаге `false`
   поведение прежнее.
3. **Поверхности** — `sessionId` в SSE, REST, REPL; на переходе эмитим и легаси-глобальный
   агрегат. Попутно удалить дублирующийся слушатель `skills` в `sse.ts:238-247`.
4. **Хард-кат (принято)** — default `true`; `tests/skills-reload.test.ts` и
   `tests/webui-skills-forward.test.ts` дополнены по-сессионными случаями; легаси-путь
   `onChange` без `sessionId` сохранён для старых клиентов, но не является основным.
   Текст `unload_skill` и `mma-user-guide.md` обновлён. Долг в `debt.md` не создаём:
   легаси-SSE оставлен намеренно как совместимость, а не отложенная работа.
5. **Необязательно** — владение тулов `ModuleDef.tools()` с owner `skills`, arch-тест.

Каждая волна: целевые тесты + `bun run quality`, отдельный коммит, откатываема. Полный
`bun test` — только на деплое/релизе.

## 7. Гейты и ограничения

- `src/modules/skills/module.ts` — 297/300 строк. Логику форка и промпт-блоки выносим в
  новые файлы; потолок только уменьшается, allowlist пуст.
- Пути `src/modules/skills/module.ts` и `lifecycle.ts` менять нельзя: на них опираются
  `tests/arch/health-coverage.test.ts`, `tests/modules/health-coverage.test.ts`,
  `tests/arch/build-composition.test.ts`.
- Переписываются только `tests/skills-reload.test.ts` и `tests/webui-skills-forward.test.ts`;
  остальные skills-тесты остаются валидными. Регрессионный тест — в `tests/`, не
  `tests/integration/**`.
- INV-3/4 (module boundaries), INV-16 (один assembler), INV-1/2 (владение тулов) сохраняются.

## 8. Риски

- `SkillUsage.recordLoad` пишет tmp-файл с `process.pid` (`usage.ts:75-85`) — коллизия при
  параллельных сессиях; нужен уникальный суффикс.
- `hasAny()` на bootstrap: пустой каталог на старте → тулы не регистрируются до рестарта
  (предсуществующий долг, в этой задаче не чиним).
- Если волна 4 оставит легаси-глобальный SSE, это регистрируется в `debt.md` с `DEBT()`-маркером
  и гвардом `tests/arch/debt-register.test.ts`. Если все волны закрыты — долг не создаём.
