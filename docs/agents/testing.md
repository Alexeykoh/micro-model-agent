# Testing & Certification

## Тестирование агента из консоли (agent-driven)

Агент (opencode) может тестировать MMA напрямую через терминал, без интерактивного REPL:

```bash
# Одноразовый прогон: без AGENTS.md, выход сразу после ответа, песочница
bun run mma "<промпт>" --no-agents-md --exit-on-complete -d <путь-к-песочнице>
```

- **Песочница:** всегда тестируй внутри `_testing/` в корне проекта (например `_testing/<case-name>/`), никогда в корне или в `src/`. Папка `_testing/` добавлена в `.gitignore`.
- **`--no-agents-md`** — не грузить AGENTS.md в системный промпт (иначе агент получит инструкции проекта и поведёт себя иначе, чем в чистой среде).
- **`--exit-on-complete`** — завершиться сразу после первого финального ответа; интерактивные тулзы (`question`/`approve`) не блокируют stdin, а возвращают ошибку.
- **`-d <dir>`** — рабочая директория агента (туда он создаёт файлы).
- Каждый прогон создаёт сессию в `~/.mma/sessions/<id>/` (`meta.json` + `history.jsonl` + `session.jsonl`). После прогона можно смотреть:

  ```bash
  bun run mma session list
  bun run mma session show <id>
  ```

**Правила тестового прогона:**

1. Новый тест-кейс = новая подпапка `_testing/<case-name>/`.
2. Промпт формулируй конкретно: что создать, с каким содержимым, куда.
3. Оценивай результат по фактам (файлы на месте, содержимое корректно, exit code), а не по словам агента.
4. Если тестируешь фикс/фичу — сначала целевые тесты (`bun test <файлы задачи>`) + `tsc --noEmit`, потом прогон MMA. Полный `bun test` — только при деплое/релизе.
5. **⚠️ Глобальный пакет перехватывает прогоны вне репо.** Если запускать `bun run mma` / `mma` из директории без `package.json` проекта (например, из песочницы в `%TEMP%`), bun резолвит **глобально установленный** `mma` (`%APPDATA%\npm\node_modules\micro-models-agent`, версия может быть старой — см. `mma --version` в выводе). Правки в `src/` при этом **не выполняются вообще** — фикс «не работает», хотя он корректен. Всегда запускай из корня репо и указывай песочницу через `-d <path>`; проверяй строку `Environment: ... mma <версия>` — она должна совпадать с `package.json` репо.

## Гейт харнесса (`harness validate`)

Структурная проверка харнесса (system-промпт, тулы, скиллы, AGENTS.md, память, конфиг) —
обязательный гейт: включена в `bun run quality` и `bun run quality:posix`, в CI-джобы `quality`
и `quality-posix`. Файлы — `scripts/harness-gate.ts` (обёртка) и
`tests/harness/quality-gate.test.ts` (гейт-тест).

```bash
bun run quality:harness                                  # как в quality/CI
bun run src/cli/main.ts harness validate                 # напрямую, без глобального mma
bun run src/cli/main.ts harness validate --json          # машинный отчёт
```

- **Коды:** `0` — pass и warning; `1` — хотя бы одна error-проверка. Warning'и не валят гейт.
- **Контекст:** обёртка фиксирует `MMA_CONTEXT_WINDOW=131072`, иначе пустой конфиг даёт дефолт
  32768 и AGENTS.md не влезает в 10% system-share. Свой `MMA_CONTEXT_WINDOW` в окружении
  переопределяет пин.
- **Изоляция:** пишущих проверок нет, но для чистого профиля задавай `MMA_CONFIG_DIR` на
  временную папку.
- Проверяй из корня репо: иначе bun подхватит глобальный `mma` (см. правило 5 выше).

## Onboarding (meet / init)

Ручные сценарии для онбординга (`meet` / «Познакомимся» и `init`). Юнит-тесты покрывают
движок на фейковом агенте; ниже — то, что проверяется только вживую.

> **⚠️ Caveat:** как и любой прогон, запускай из **корня репо** (`bun run mma …`), а песочницу
> указывай через `-d <path>`. Иначе bun подхватит глобально установленный `mma` (старый `dist/`)
> и правки в `src/` не выполнятся — см. правило 5 в разделе выше.

1. **Оффер после первого запуска.**
   - Провайдер поднят и модель загружена: после `mma setup` (re-exec) REPL показывает `[Y/n]`
     «Познакомимся?»; `Esc`/`n` — выход без записи.
   - Провайдер недоступен: оффер **не** показывается, вместо него спокойная подсказка
     (`/provider check`, `mma provider check`); ничего не пишется.

2. **`/meet` — домен разработки.**
   - Запусти `mma`, введи `/meet`, ответь: домен «разработка и API», имя, язык `ru`, стиль
     «кратко», стек, «не коммить/пушить сам».
   - Проверь `~/.mma/memory/preferences.json` → `domain`, `name`, `language`,
     `response_style`, `autonomy`; `~/.mma/memory/facts.md` → стек и **дословное** правило
     «не коммить/пушить».
   - `/memory` показывает те же ключи; `/memory get domain` возвращает значение.
   - Агент сам вызывает `meet_done` → режим завершается, в чат идёт `✓`-сводка.

3. **`/meet` — не-разработческий домен (smart home).**
   - `/meet`, домен «умный дом и ассистент»; убедись, что **нет** вопросов про стек/язык кода,
     а в память попадают `domain=smart-home,assistant` и факты (Home Assistant, устройства).
   - Проверь, что `facts` записаны на языке пользователя, а preference-токены — английские
     (`domain`, `autonomy`).

4. **`/memory` round-trip.**
   - `/memory set favorite_city Moscow` → `/memory get favorite_city` → `Moscow`.
   - `/memory find moscow` находит запись; `/memory unset favorite_city` удаляет.
   - `/memory forget facts 1` удаляет одну запись и сообщает об этом; повторный вызов на
     пустой категории даёт мягкое `memory_entry_not_found`.

5. **`mma agents init` — AGENTS.md.**
   - Песочница **без** `AGENTS.md`: `bun run mma agents init -d _testing/init-new` → файл создан в
     `_testing/init-new/AGENTS.md`, содержимое осмысленно и не про выдуманные фреймворки.
   - Песочница **с** существующим `AGENTS.md`: запусти снова → агент показывает diff
     предлагаемой версии, **спрашивает подтверждение** и улучшает файл in place (не затирает вслепую).
   - Не-кодовый workspace (папка заметок/конфигов): `agents init` не требует lockfile/сборки.

6. **Прерывание и выход из режима.**
   - `Esc` посреди `meet` прерывает **только текущий ход** — режим знакомства остаётся активным,
     уже подтверждённые `remember`-записи сохраняются; следующий ввод продолжает интервью.
   - `/meet stop` (алиас `/meet end`) завершает режим без сводки: блок-guide снимается, allowlist
     сбрасывается, в чат идёт `Знакомство завершено.`; повторный `/meet` продолжает с чистого листа.
   - `/meet stop` при неактивном режиме отвечает `Знакомство не запущено.` и ничего не меняет.
   - Повторный `/meet` во время активного знакомства печатает подсказку
     `Знакомство уже идёт. Выполни /meet stop, чтобы завершить.` (без перезапуска интервью).

## Тестирование web UI (Playwright)

Веб-интерфейс (`mma web`) проверяем **через Playwright**, а не глазами по скриншотам.
Repos уже зависит от `playwright` (см. `package.json`); браузеры стоят в
`%LOCALAPPDATA%\ms-playwright`.

> **⚠️ Правило:** Playwright запускается **только по явной команде пользователя**. Без его
> просьбы агент не открывает браузер и не гоняет UI-сценарии сам — это медленно и создаёт
> внешние процессы (то же касается поднятия `mma web` «на всякий случай»).

**Запуск сервера** — контролируемо, фоном, не блокируя работу (всегда из корня репо, иначе bun
подхватит глобальный `mma` — см. правило 5 выше):

```powershell
# фоном + логи в файл + PID в переменной (не держит сессию, можно проверять/останавливать)
$p = Start-Process bun -ArgumentList 'run','src/cli/main.ts','web','--port','4319','--host','127.0.0.1','--no-open' `
  -WorkingDirectory 'E:\projects\micro-models-agent' `
  -RedirectStandardOutput "$env:TEMP\mma-web.out.log" -RedirectStandardError "$env:TEMP\mma-web.err.log" `
  -PassThru -WindowStyle Hidden
$p.Id                                    # PID — в файл/переменную
(Invoke-WebRequest http://127.0.0.1:4319/ -UseBasicParsing).StatusCode   # readiness-поллинг: 200
# ... работа ...
Stop-Process -Id $p.Id                    # остановка по PID
```

- **Логи** — только через файлы (`$env:TEMP\mma-web.*.log`); не выводить `mma web` в «передний план».
- **Readiness** — поллить `/` или `/api/providers` до `200`, а не `Start-Sleep` вслепую.
- **Остановка** — строго по сохранённому PID (`Stop-Process -Id`), не «убить все bun».
- **Ассеты перечитываются на каждый запрос** (`WebUiState.assetSource` → `loadAssets()`; фронтенд
  — `.ts`, транслируется на лету через `Bun.Transpiler`), поэтому правки
  `src/modules/webui/assets/**` видны в браузере **без рестарта**. Изменения в `src/**/*.ts`
  (серверная логика) по-прежнему требуют перезапуска сервера.

**Dev-режим** — для правок серверной логики с автоперезапуском:

```bash
bun run web:dev                  # bun --watch src/cli/main.ts web --no-open
bun run web:dev -- --port 4319   # с фиксированным портом
```

`--watch` перезапускает сервер при изменении `src/**/*.ts`; правки
`src/modules/webui/assets/*` подхватываются и так (live reload ассетов, см. выше).

**E2E-харнесс** — изолированный прогон настоящего `mma web` (`tests/e2e/web-harness.ts`):

```bash
bun run test:e2e   # vitest run --config vitest.e2e.config.ts (только по явной просьбе)
```

- Харнесс сидит изолированный `MMA_CONFIG_DIR` во временной папке (`seedE2EConfigDir`
  с не-виргин dummy-конфигом — setup-гейт закрыт, внешних сетевых вызовов нет),
  поднимает `bun run src/cli/main.ts web --host 127.0.0.1 --no-open` дочерним процессом,
  ждёт URL из stdout + readiness `/` до `200`, после сценария останавливает процесс
  по хендлу и удаляет временный конфиг. Реальный `~/.mma` не затрагивается.
- Сценарии (`tests/e2e/*.e2e-test.ts`, отдельный конфиг — не входят в `bun test`):
  `web-provider-dialog` (boot + вложенный поп-ап провайдера: open/Esc/backdrop/save).
  Без бинарника Chromium или под Bun — graceful skip (тот же гард, что в `webui-smoke`).
- Артефакты каждого сценария — в `_testing/web-e2e/<scenario>/` (gitignored):
  `*.png` скриншоты ключевых шагов, `*.html` снапшот DOM, `*.console.log` ошибки консоли,
  `*.result.json` итог, `server.{out,err}.log` логи сервера.

**Скрипт-драйвер** (видимый браузер, замедление, чтобы наблюдать шаги; запускать только по просьбе):

```js
import { chromium } from "playwright";
const browser = await chromium.launch({ headless: false, slowMo: 400, args: ["--start-maximized"] });
const page = await browser.newPage({ viewport: null });
await page.goto("http://127.0.0.1:4319/");
```

Альтернатива без своего скрипта — **Playwright MCP** в opencode (`@playwright/mcp`, прописан в
`~/.config/opencode/opencode.jsonc`): после рестарта opencode браузером можно «тыкать» интерактивно.
Запускай сервер с `--isolated` (`args: ["@playwright/mcp@latest", "--isolated"]`): иначе при
уже открытом браузере тест падает с «Browser is already in use», и это не дефект MMA.

**Тестовые страницы и картинки.** Не тяни внешние картинки (picsum и т.п.) в демо/тестовые
сайты: в тестовой сети они отдают 403, и страница выглядит сломанной. Клади локальный
SVG/заглушку внутрь проекта — тогда проверка работает без сети.

**Опорные селекторы (стабильные якоря UI):**

| Что | Селектор |
| --- | --- |
| открыть настройки | `#openSettings` |
| вкладка «Модель и провайдер» | `[data-p="model"]` |
| панель настроек | `[data-panel="model"]` |
| «+ добавить» / шаблон / доп. поля | `.sec-add`, `.pform-preset`, `.pform-adv` |
| вложенный поп-ап провайдера | `#providerOverlay` (`.overlay-nested.open`), `#providerFormHost`, `#providerFormTitle` |
| список моделей | `.model-item` (`.active` — выбранная) |
| список провайдеров | `.provider-item` (`.chip` действия, `.chip.danger` — удалить) |

**⚠️ Не гоняй пишущие проверки по реальному `~/.mma`.** Добавление/удаление провайдера живьём
мутирует рабочий конфиг. Указывай `MMA_CONFIG_DIR` на временную папку с валидным `config.json`
(или доменами), запускай сервер с ней — UI будет изолирован.

**Ключевые инварианты (проверять в сценарии):**

1. Список моделей соответствует **активному** провайдеру и обновляется после переключения
   (`postConfig("provider.active")` → `reconfigure` → `/api/models`).
2. Добавление провайдера на легаси-конфиге (`provider.type` без `entries`) **не затирает**
   существующий — он попадает в `entries[0]` и остаётся активным.
3. Имя нового/переименованного провайдера уникально (коллизия → `409 name-conflict`).

## Серия надёжности (reliability eval)

Повторяемая серия прогонов `mma` на промптах `bench/landing-bench` с явными порогами и
воспроизводимым вердиктом. Спека — `docs/specs/2026-12-21-agent-efficiency-quiet-design.md` §2.3.

- **Оффлайн-тесты (в сюите):** `bun test tests/evals-reliability.test.ts` — нормализация
  mma/opencode-прогонов, таймаут → `success=false`, cache hit, агрегаты (медиана/p95),
  пороги, пустая серия = fail, текущий `p1-mma` (`exit=1`) валит `requireExitZero`. Без сети
  и модели.
- **Живая серия (только явная команда, не в `quality`/CI):**

  ```bash
  bun run evals:reliability --prompts p1,p2 --reps 2 --timeout-min 15
  bun run evals:reliability --prompts p1,p2 --reps 2 --dry-run   # только план
  ```

  Флаги: `--prompts`, `--reps`, `--timeout-min`, `--out`, `--thresholds`, `--force`,
  `--dry-run`. Команда последовательно запускает `bench/landing-bench/run-bench.mjs` для
  `mma` со свежим stamp на каждый повтор, пишет `<out>/summary.json`, `<out>/verdict.json`
  (детерминированный, без timestamp) и `<out>/summary.md`, возвращает exit code `1` при
  провале любого порога.
- **Пороги:** `bench/landing-bench/thresholds.json` (`minRuns`, `successRate`,
  `requireExitZero`, `requireBuildOk`, `requireMinFinalAnswer`, `maxP95WallMin`,
  `maxMedianTokens`, `minCacheHitRate`, `maxP95ToolCalls`, `maxVisibleWords`). Подробности —
  [bench/landing-bench/README.md](../../bench/landing-bench/README.md).
- **Ядро:** `src/modules/evals/reliability.ts` (чистые функции: `normalizeRun`,
  `aggregateSeries`, `evaluateThresholds`).

## Наблюдения за маленькими моделями

> **Журнал:** [docs/small-model-observations.md](./docs/small-model-observations.md)

При обнаружении систематической особенности поведения маленьких моделей (Qwen3.5-9B и подобных) —
например, «модель создаёт файлы через bash вместо `write_file`» — **обязательно** запиши наблюдение
в `docs/small-model-observations.md`: симптом, где проявилось (сессия/сценарий сертификации),
реакция harness (существующий механизм или новый фикс), статус. Не исправляй такое поведение
точечным костылём без фиксации в журнале: паттерны повторяются между сессиями и сценариями,
и знание о них должно пережить рефакторинги. Формат записи описан в самом файле.

## Model Certification

> **Spec:** `docs/specs/2026-08-05-model-certification-design.md` — offline harness that runs test scenarios through the real agent against a (model, provider) pair.

**Status:** Implemented.

Purpose: distinguish "this model works with MMA on this backend" from "untested". A certification is **not** a general endorsement — it states that on a specific provider URL the model ran the suite and passed N/M repetitions.

- **Commands:** `mma model certify <name> [--provider-url <url>] [--tags core,security,image,network,browser,shell,research] [--scenarios <ids>] [--reps N] [--force] [--clean]`, `mma model cert-status <name>`, `mma model cert-list`, `mma model uncertify <name>`.
- **Targeted re-run:** `--scenarios <ids>` (comma-separated, case-insensitive) runs only those scenarios and MERGES the fresh results into the existing certification entry — previous results for non-rerun scenarios are preserved verbatim (`mergePartialResults()` in `cli.ts`). A partial run does NOT require `--force` (it's an incremental update); a full-suite re-run still does. Unknown ids abort with the list of available scenarios.
- **Per-rep timeout:** default 300s; override via CLI `--timeout <ms>` (run-level) or per-scenario `timeoutMs` (YAML + `CertScenario`, validated >= 1000). Priority: `scenario.timeoutMs` → `opts.timeoutMs` → 300_000. Scenario 3.5 ships with `timeoutMs: 600_000` — slow local reasoning models (~30-45s per LLM call, ~12 iterations) complete the task correctly but miss the old default (see docs/small-model-observations.md).
- **Audit gate vs exit-on-complete:** the harness runs the agent with `--exit-on-complete`; its fast-exit on a hallucination-retry-flagged first response does NOT bypass the final audit gate when a plan is active (`agent.ts`) — otherwise a model that answers "done" without finishing the plan passes silently.
- **Tags:** `core` (default, no external deps), `security` (requires config, applied per-scenario), `image`, `network`, `browser`, `shell`, `research`.
- **Per-scenario config:** scenarios can declare `config:` overrides that are deep-merged into the base config and written to the sandbox as `<sandbox>/.mma/config.json`. The spawned process reads it via `MMA_CONFIG_DIR` env var. This enables security/LSP testing without requiring the user's global config to have those features enabled.
- **Manifest:** **global** `~/.mma/certifications.json` — entries keyed by `(model, providerUrl)`, recording `mmaVersion`, suite summary, and per-scenario results. Certifications are machine-scoped (model+provider), not project-scoped: marks are visible from any working directory. A bundled copy ships with the package (`certification/certifications.json` in the repo → copied to `dist/certification/` by `scripts/copy-assets.ts`) and is synced into the global manifest at every startup (`syncGlobalManifest()` in `manifest.ts`, called from `bootstrap.ts`): on a package update the bundled entries overwrite their keys; user-local certifications for other keys are preserved. A snapshot file (`~/.mma/certifications.synced.json`) prevents rewrites between updates. Legacy per-project manifests (`<project>/certification/certifications.json`, git-tracked) are still read and merged into every display lookup (`readMergedManifest`); `uncertify` cleans both stores.
- **Checkmarks:** `mma model list` and REPL `/model` show `✔` (certified on this provider, MMA version matches), `○` (certified on an older MMA version — re-run `--force`), `·` (not certified).
- **Harness mechanics:** spawns `bun src/cli/main.ts` per scenario rep with `--no-agents-md --exit-on-complete -d <sandbox>`, injecting `(model, provider)` via the existing env overrides (`MMA_MODEL`, `MMA_PROVIDER_BASEURL`, `MMA_PROVIDER_APIKEY`, `MMA_CONTEXT_WINDOW`). Fact-checks: files, exit code, output substring (`outputContains` for security scenarios). M/N tally per scenario (default 2/3).
- **Source:** `src/modules/certification/` (`types`, `scenarios`, `loader`, `fact-checker`, `runner`, `manifest`, `cli`). It is an offline tool independent of the agent loop — never part of the system prompt or context.
- **Scenarios:** builtin in `scenarios.ts` (ported from `docs/testing/scenarios.md`); user-defined YAML in `<project>/.mma/certification/scenarios/*.yaml`. Image fixtures in `docs/testing/fixtures/`.
