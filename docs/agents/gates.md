# Гейты и инварианты

Что проверяется автоматически и чем. Правило [AGENTS.md §5](../../AGENTS.md): новый инвариант
сразу получает гейт, иначе он живёт до следующего крупного изменения.

## Как прогнать

```bash
bun test tests/arch tests/output  # гейты (целевые)
bun run quality             # typecheck + frontend + check:arch + lint + fallow + quality:harness
bun run quality:harness     # только структурная валидация харнесса
bun run check:arch          # только tests/arch + tests/output
bun test tests/arch         # один набор
# полный bun test — только при деплое/релизе
```

`bun run quality` **не** запускает всю сюиту — только архитектурные гейты. В работе гоняй тесты,
относящиеся к задаче; полный прогон — при деплое/релизе и в CI.

## Инвариант → гейт

| Инвариант | Гейт |
| --- | --- |
| Модуль не импортирует ядро напрямую (INV-3/4) | `tests/arch/module-boundaries.test.ts` |
| Один путь выполнения хода, MoE удалён (INV-22) | `tests/no-moe-surface.test.ts` |
| Steering: инбокс вне `SlotQueue`, порт в `core/api` (INV-ST1/ST6) | `tests/arch/steer-boundaries.test.ts` |
| Steering: инъекция только на границах, не в тулах/forced-final (INV-ST2/ST7) | `tests/core/steer.test.ts`, `tests/core/tool-pairing.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| Steering: логи до инъекции, `role:"user"`, провенанс (INV-ST3) | `tests/core/steer.test.ts`, `tests/arch/session-provenance.test.ts` |
| Steering: fallback без потери и с сохранением id (INV-ST4/ST5) | `tests/webui-steer.test.ts`, `tests/core/steer.test.ts` |
| Steering: только HTTP путь включает режим (INV-ST8) | `tests/webui-steer.test.ts` |
| Steering: пауза + новое сообщение — явное исключение INV-P2 | `tests/core/steer.test.ts`, `tests/core/agent-pause.test.ts` |
| Один путь финального вердикта, без второго Goal-верификатора (INV-22) | `tests/arch/single-verification-path.test.ts`; карта — `docs/agents/gate-responsibility-map.md` |
| Enforcement в одной точке (INV-9/10) | `tests/tools/security-decl.test.ts`, `tests/tools/enforcement-*.test.ts` |
| Каждый fs-write тул с `pathArgs` покрыт снапшотом или явным исключением | `tests/arch/changes-coverage.test.ts` |
| Единственный писатель терминала | `tests/output/no-direct-console.test.ts`, `tests/output/source-filled.test.ts` |
| Дефолты не дублируются по коду | `tests/arch/default-single-source.test.ts` |
| Файл ≤300 строк | `tests/arch/file-size.test.ts` |
| Долги не осиротели (пометка ↔ реестр) | `tests/arch/debt-register.test.ts` |
| TODO/FIXME/XXX в `src/` не живут без `DEBT(<id>)` | `tests/arch/todo-tracking.test.ts` |
| Стиль чата по STYLE.md | `tests/arch/style-rules.test.ts` |
| Пользовательские строки — через `t()`, не литералом в стоке | `tests/arch/style-rules.test.ts` (`USER_VISIBLE_SINK_RES`) |
| Таймауты согласованы между слоями | `tests/arch/timeout-relations.test.ts` |
| Платформенные скипы объявлены | `tests/arch/platform-skips.test.ts` |
| Провенанс сессии/событий | `tests/arch/session-provenance.test.ts` |
| Fail-open оставляет сигнал (INV-15) | `tests/arch/observability-coverage.test.ts` |
| Подсказки модели не расходятся с enforcement | `tests/arch/guidance-enforcement.test.ts`, `tests/tools/bash-block-alternative.test.ts` |
| Рамка недоверенного контента не рвётся в производных каналах | `tests/tools/untrusted-content-framing.test.ts`, `tests/core/tool-digest-policy.test.ts` |
| Поведенческий шаг не закрывается статикой/авто-аудитом (без keyword-эвристики) | `tests/execution/verify-evidence-class.test.ts`, `tests/execution/auto-close-behavior.test.ts`, `tests/execution/plan-evidence-tool.test.ts` |
| Опции LLM-вызова задаются в одном месте | `tests/arch/llm-call-options.test.ts` |
| Каталог команд и handler-map | `tests/core/command-catalog.test.ts` |
| Стратегия reasoning резолвится провайдером (INV-R) | `tests/core/reasoning-strategy-resolve.test.ts` |
| Воспроизводимость ходов | `tests/replay/invariants.test.ts` |
| Тенант и авторизация сервиса | `tests/service/tenant-authz.test.ts` |
| Readiness не залипает на транзиентном отказе; исход задачи в `session.jsonl` (INV-SR-1..6) | `tests/service/ready-retry.test.ts`, `tests/service/task-outcome-log.test.ts` |
| Сервисные prompt-профили внутренние: короткий профиль до `full`, restore в `finally` (INV-SI-1/2/5) | `tests/arch/service-prompt-profiles.test.ts`, `tests/service/interactive-prompt-profile.test.ts` |
| XSS/HTML-стоки во фронтенде | `tests/webui-xss-guard.test.ts` |
| Бета: версия < 1.0.0 | `tests/version-beta.test.ts` |
| Харнесс проекта структурно валиден (system/тулы/скиллы/AGENTS.md/память, только ошибки) | `bun run quality:harness`, `tests/harness/quality-gate.test.ts` |
| Ссылки в Markdown резолвятся | `tests/docs-link-check.test.ts` |
| package.json ↔ bun.lock согласованы (supply-chain) | `tests/check-lockfile.test.ts`, pre-commit `.githooks/pre-commit` |
| High/critical advisory без причины и срока не игнорируется | `tests/check-audit.test.ts`, CI `supply-chain` |

## Где что лежит

| Каталог | Что держит |
| --- | --- |
| `tests/arch/` | архитектурные инварианты; сюда добавляется новый гейт |
| `tests/output/` | единственный писатель терминала, формат вывода |
| `tests/tools/` | поведение тулов и их границы (scope, allowlist, SSRF, workdir-jail) |
| `tests/security/` | DLP, taint, SSRF, egress, шифрование at-rest |
| `tests/core/` | петля, контекст, компакция, провайдеры, сессии |
| `tests/harness/` | `mma harness show/diff/validate`: представление, diff, структурный гейт |
| `tests/modules/` | lsp, indexer, skills, memory, browser, setup, updater |
| `tests/webui-*.test.ts` | веб-поверхность: лимиты, SSE, XSS, i18n, DOM |
| `tests/service/` | HTTP API v1: тенант, идемпотентность, SSE-лимиты |
| `tests/replay/` | повтор хода по логу |
| `tests/integration/`, `tests/e2e/` | **вне** `bun test` (исключены в `bunfig.toml`) — отдельные конфиги (`test:integration`, `test:e2e`) |

## Ворота CI

| Где | Что гоняет |
| --- | --- |
| `bun run quality` (локально и CI) | typecheck, frontend typecheck, `check:arch`, Biome, fallow, `quality:harness` |
| CI `quality` | плюс coverage **87% funcs / 90% lines**, `evals:check`, `tests/replay` |
| CI `quality-posix` | `quality:harness`, `tests/arch`, `tests/core`, `tests/tools` на Linux |
| CI `supply-chain` (еженедельно + вручную) | `bun audit --json` + `scripts/check-audit.ts`, guard `scripts/check-lockfile.ts` |
| pre-push на `master`/`main` | `bun run quality && bun test` (обход `--no-verify`) |
| pre-commit | `scripts/check-lockfile.ts`: согласованность package.json и bun.lock (без сети) |

Coverage-порог — `scripts/coverage-check.ts`. Это значит: локально зелёные целевые тесты по задаче
и `quality` не гарантируют зелёный CI — полная сюита и покрытие проверяются при деплое/в CI.

## Правила пополнения

1. Новый инвариант — тест в `tests/arch/` (или `tests/output/`), затем строка в таблице выше.
2. Гейт не дублирует реализацию и не проверяет приватные детали: только контракт.
3. Если правило проверить нельзя — это долг в [debt.md](./debt.md) с триггером, а не «текст в доке».
4. Перечень файлов не поддержан вручную: полный список — `ls tests/arch`; историю фич смотри в
   [feature-history.md](./feature-history.md).
