# Анализ времени запуска `mma` (0.27.1, Windows)

Дата: 2026-12-18. Ветка: `chore/startup-perf-analysis` (от `dev`, дерево = 0.27.1).
Окружение замера: Windows, Bun 1.3.14, глобальная установка `~/.mma/current/app/main.js`
(4.39 МБ, минифицированный bundle), 5 записей `provider.entries`, `media.enabled=true`,
глобальные скиллы `~/.agents/skills` (519 файлов / 405 `.md` / 189 каталогов).

## 1. Что измерялось

| Сценарий | Время |
|---|---:|
| `bun --version` (сам рантайм) | ~40 мс |
| `mma --version` (через `main.js`, прогретый) | ~1.2–1.3 с |
| `mma --help` | ~1.6–2.0 с |
| `mma` (REPL, stdin `/exit`, `-d` temp) | **~7.5–9.7 с** (обычно ~8.4 с) |
| `bun run src/cli/main.ts --version` из исходников (прогрет) | ~238 мс |

Профилирование: `bun --cpu-prof` / `--cpu-prof-md` для `mma --version` и для
`mma` с `/exit`, плюс прямые микрозамеры тяжёлых импортов и фаз.

## 2. Куда уходят ~8.4 с

Доли — по CPU-профилю запуска и микрозамерам; ошибка оценки ±0.3–0.5 с.

| # | Причина | Вклад | Где в коде |
|---|---|---:|---|
| 1 | `TokenCounter` жадно создаёт `new Tiktoken(cl100k)` ~**14 раз** за старт | **~4.4–4.6 с (≈52%)** | `src/llm/token-counter.ts:58-75` |
| 2 | Eager-импорт `playwright` при загрузке `main.js` (даже для `--version`) | **~0.8–0.9 с** | `src/modules/browser/driver.ts:2` |
| 3 | `MediaModule.setup()` ждёт PowerShell/WinRT-опрос; media включён по умолчанию | **~0.8–1.0 с** + фоновый PowerShell каждые 2 с | `src/modules/media/module.ts:48-54`, `src/modules/media/os-media.ts:39-50`, `src/config/defaults.ts:200` |
| 4 | Расшифровка 4 секретов `provider.json`: 8× `scryptSync` | **~0.6 с** | `src/modules/security/encryption.ts:88-90,120-122`, `src/config/domains.ts:105-139` |
| 5 | Telegram-подобный eager-импорт `pdfjs-dist` (+ `@napi-rs/canvas` → `loadSystemFonts`) | **~0.3–0.4 с** | `src/modules/documents/handlers/pdf.ts:25-27,49`, `handlers/index.ts` |
| 6 | Синхронный рекурсивный скан 405 `.md` с `statSync` на каждый файл | **~0.25–0.3 с** | `src/modules/skills/loader.ts:84-130`, `src/core/bootstrap/workspace-phase.ts:163` |
| 7 | Прочее: парсинг bundle 4.4 МБ, инициализация модулей, PATH-пробы, I/O | ~0.5–0.8 с | `dist/main.js`, `src/core/environment.ts` |

Микрозамеры (Bun, из `~/.mma/versions/0.27.1/app`):

- `import("playwright")` — **~0.83–0.94 с** (тёплый 0.77–0.86 с); `bun -e 1` — ~0.12–0.15 с.
- `new Tiktoken(cl100k)` (за вычетом старта Bun) — **~0.32–0.5 с** за экземпляр.
- `import("pdfjs-dist/legacy/build/pdf.mjs")` — **~0.42–0.69 с**.
- `readOsMedia()` на Windows (PowerShell + WinRT) — **~0.83–0.99 с**; минимальный
  `powershell -NoProfile -Command ...` на этой машине — ~1.6 с.
- `loadConfig()` с текущим `~/.mma` — **~0.61–0.67 с**.
- `SkillsLoader.loadFromAllSources(...)` — **~0.25–0.29 с**.

## 3. Ключевые находки

### 3.1. `TokenCounter` — главный пожиратель старта

`src/llm/token-counter.ts` в конструкторе синхронно делает `new Tiktoken(cl100k)`
и статически импортирует `cl100k_base` (строка 4, 63–67). `o200k` уже ленивый
(`ensureEncoder`, 70–75), а `cl100k` — нет. На каждом старте создаётся 14 экземпляров:

- `setupProviderPhase` → `buildActiveProvider` → `ProviderManager.active` →
  `OpenAICompatProvider.constructor` (`src/llm/openai-compat.ts:64`) — **1**;
- `setupSessionPhase` → `createContextManager` (`src/core/bootstrap/context-factory.ts:55`) — **1**;
- асинхронный `agent.reconfigure()` после `contextProbe` (контекст 128K→1M):
  `buildActiveProvider` + `new TokenCounter` (`src/core/agent/provider-phase.ts:82,92`) — **2**;
- `new Repl` → `setupCompleter` → `refreshModelCache` → `agent.getProviderFor(active)`
  (`src/cli/repl-completer.ts:159`, `src/core/agent/provider-phase.ts:172-186`) — **1**;
- `Repl.start` → `probeProviders(...entries.map(...getProviderFor))` при `entries.length > 1`
  (`src/cli/repl-start.ts:126-140`): для каждого из 5 провайдеров новый `ProviderManager`;
  `setModel()` строит active (ещё один `TokenCounter`), затем `switch(name)` строит целевой
  (для 4 неактивных — второй). Итого `5 + 4 = 9` конструкций. **~4.2 с CPU только в этом блоке.**
  Причём весь `map` синхронный — блокирует event loop сразу после `rl.prompt()`.

Примечание: `getProviderFor` создаёт новый `ProviderManager` и вызывает `setModel()`
(который сбрасывает кэш и строит active-провайдера), а потом `switch(name)`; для
неактивного провайдера это два провайдера/два `TokenCounter` на один запрос.

### 3.2. `playwright` грузится при любом запуске, включая `--version`

`browser/driver.ts:2` статически импортирует `{ chromium } from "playwright"`.
В сборке `bun build --packages external` этот внешний импорт становится внешним ESM-импортом
в начале `main.js` и выполняется до `main()` — даже если браузер не используется.
`bun --cpu-prof-md main.js --version` показывает: почти всё время 1.32 с — загрузка
`playwright-core` (`coreBundle.js`, `utilsBundle.js`, zod и т.п.).
`preflight.ts` уже использует динамический `await import("playwright")`, а `driver.ts` — нет.

### 3.3. Media по умолчанию блокирует bootstrap и спамит PowerShell

`DEFAULTS.media = { enabled: true, pollMs: 2000, captureEnabled: true, ... }`
(`src/config/defaults.ts:200`). `MediaModule.setup()` (`module.ts:48-54`) `await this.poll()`
— на Windows это `readWinrt()`: запуск `powershell -NoProfile -Command "<WinRT>"` через
`execFile` (`os-media.ts:39-50`), ~0.8–1.0 с ожидания на каждом старте. Затем
`startAudio()` запускает PowerShell-хелпер WASAPI, который живёт в фоне.
Хуже: `setInterval(() => void this.poll(), pollMs)` с `pollMs=2000` запускает новый
PowerShell-процесс каждые 2 секунды на протяжении всей сессии.

### 3.4. Конфиг: scrypt на каждый секрет

`loadDomainFiles` → `decryptDomain` → `ConfigEncryptor.decrypt` проходит все домены.
В `provider.json` 4 зашифрованных значения; `decryptString` на каждое делает **два**
`scryptSync` (encKey + hmacKey, `encryption.ts:120-122`). Итого 8 синхронных scrypt —
~0.6 с на каждый старт. Ключ в `~/.mma/.encryption-key` — 32 случайных байта, то есть
scrypt здесь не защищает от перебора пароля, а только растягивает ключ из файла.

### 3.5. PDF-обработчик тянет pdfjs и canvas на старте

`handlers/index.ts` статически импортирует `pdfHandler`; `pdf.ts:25-27,49` статически
импортирует `pdfjs-dist` и `pdf.worker.mjs`, а pdfjs при инициализации подгружает
`@napi-rs/canvas` (`loadSystemFonts` ~137–199 мс в профиле). Это происходит при загрузке
модуля `documents` в bootstrap, хотя PDF в большинстве запусков не читается.
Похоже, pdfjs при этом попал внутрь `main.js` (код pdfjs есть в bundle), что увеличивает
размер/время парсинга — стоит отдельно проверить, почему `--packages external` его не вынес.

### 3.6. Скиллы: ~405 `.md` синхронно на старте

`setupWorkspacePhase` синхронно вызывает `loadFromAllSources(builtin, ~/.agents/skills, project)`.
`scanDir` делает `readdirSync` без `withFileTypes` и затем `statSync` на каждый entry
(519 файлов, 189 каталогов), читает каждый `.md` целиком и парсит frontmatter.
Это ~0.25–0.3 с на Windows. `skillManifestIntegrityOk` дополнительно проверяет
`existsSync(skills-manifest.json)` на каждый файл.

## 4. Варианты улучшений

### P0 — быстрые и безопасные (ожидаемо −6 с: ~8.4 → ~2.0–2.5 с)

1. **Ленивый общий `TokenCounter` / `Tiktoken`** (`src/llm/token-counter.ts`).
   - убрать статические импорты `cl100k`/`Tiktoken`; в `ensureEncoder()` лениво
     `require`/`await import` ранги и создавать `Tiktoken`;
   - кэшировать `Tiktoken` по encoding в модуле (один экземпляр на процесс) и
     переиспользовать между `TokenCounter`-ами;
   - `constructor` только запоминает `encoding`, без создания encoder.
   - Эффект: убирает все 14 конструкций из старта (**−4.4–4.6 с**); первый реальный
     подсчёт токенов (первый ход) заплатит ~0.3 с один раз. Тест: `new TokenCounter(...)`
     не инициализирует encoder до `count()/encode()/decode()`; два экземпляра делят один encoder.
2. **Не строить все провайдеры синхронно в REPL-старте** (`src/cli/repl-start.ts:126-140`,
   `src/core/agent/provider-phase.ts:172-186`).
   - `getProviderFor(name)` не должен создавать новый менеджер и вызывать `setModel()` до
     `switch(name)` (сейчас для неактивного — 2 провайдера); кэшировать провайдеров по
     `name|model` или дать `ProviderManager.providerFor(name, model)`;
   - `probeProviders` запускать отложенно (после первого idle/после первого хода) и/или
     брать уже существующие инстансы; health-проба не должна блокировать ввод.
   - После п.1 это уже дёшево, но убирает лишние синхронные построения/сетевые запросы.
3. **Ленивый `playwright`** (`src/modules/browser/driver.ts`).
   - заменить `import { chromium } from "playwright"` на кэширующий `async function loadChromium()`
     с `const { chromium } = await import("playwright")` внутри; вызывать в точках
     launch/нужности (сделать зависимые методы async/await). `index.ts` можно не трогать.
   - Эффект: **−0.8–0.9 с** на любом запуске, `--version` падает с ~1.3 с до ~0.25–0.35 с.
4. **Не блокировать bootstrap на media** (`src/modules/media/module.ts`).
   - в `setup()` не `await this.poll()` и не запускать audio синхронно: поставить
     начальный `poll`/`startAudio` через `setTimeout`/`setImmediate` или через
     `DeferredBoot` после возврата bootstrap/показа prompt;
   - health до первого poll — `ok`/`unknown` без деградации; teardown должен снимать таймеры;
   - рассмотреть уменьшение частоты poll или отказ от PowerShell-опроса (persistent-хелпер),
     либо сделать media opt-in (`enabled: false` по умолчанию — потребует решения по UX/спеке).
   - Эффект: **−0.8–1.0 с** на Windows-старте и снятие фоновой PowerShell-нагрузки каждые 2 с.
   - Быстрый workaround уже сейчас: `media.enabled=false` в `config/media.json`.

### P1 — заметный выигрыш, средний объём

5. **Ленивый `pdfHandler` / pdfjs** (`src/modules/documents/handlers/pdf.ts`, `handlers/index.ts`).
   - убрать статические импорты `pdfjs-dist` и `pdf.worker.mjs`; загружать их динамически
     внутри `parse()`/`detect()` (кэшировать промис); `Object.assign(globalThis, { pdfjsWorker })`
     выполнять после загрузки worker-модуля. Проверить, почему pdfjs оказался в `main.js`,
     и либо вынести его внешним пакетом, либо сделать отдельным chunk.
   - Эффект: **−0.3–0.4 с** при bootstrap `documents` + меньше размер/парсинг bundle.
6. **Дешёвая криптография конфига** (`src/modules/security/encryption.ts`).
   - минимальный шаг: в новом формате делать один scrypt + выводить enc/hmac-ключи
     через HKDF/HMAC (или HKDF из ключа-файла) с обратной совместимостью при расшифровке
     старого формата; поскольку ключ — случайные 32 байта, scrypt не даёт защиты от
     перебора пароля;
   - альтернатива без смены формата: параллельный async-scrypt в threadpool или
     ленивая расшифровка только активного провайдера — но это меняет контракт/сложность.
   - Смена формата конфига — это публичный контракт: нужна спека в `docs/specs/`,
     тесты round-trip/legacy-decrypt. Эффект: **−0.5–0.6 с**.
7. **Кэш/ускорение скиллов** (`src/modules/skills/loader.ts`).
   - `readdirSync(dir, { withFileTypes: true })` вместо `statSync` на каждый файл;
   - кэшировать каталог скиллов (mtime/размер/манифест) в файл индекса; читать контент
     skill лениво при `load_skill` (в `SkillMeta` хранить путь/метаданные, контент
     догружать), либо парсить только frontmatter;
   - кэшировать `skills-manifest.json` на каталог.
   - Эффект: **−0.2–0.25 с**; полезно и для больших пользовательских наборов скиллов.

### P2 — структурные/на будущее

8. **Пересмотреть `reconfigure` при старте**: `contextProbe` вызывает `agent.reconfigure()`,
   который заново строит провайдера и `TokenCounter` (после п.1 дёшево, но всё ещё лишняя
   работа). Можно ограничиться `resize` контекста, если провайдер/модель не изменились.
9. **Единый startup-трейс под env-флагом** (например `MMA_STARTUP_TRACE=1`): писать
   в `session.jsonl`/debug времена фаз bootstrap, `probeProviders`, media, skills.
   Это сделает регрессии запуска видимыми; можно добавить arch/бенч-гейт на бюджет
   (например, `--version` < 500 мс, старт без сети < 2 с).
10. **Размер `main.js` (4.4 МБ)**: проверить externalization pdfjs/тяжёлых пакетов и/или
    code-splitting, чтобы `--version`/`--help` не парсили весь bundle.

## 5. Ожидаемый результат

| Этап | Оценка старта `mma` | `mma --version` |
|---|---:|---:|
| Сейчас (0.27.1) | ~7.5–9.7 с (~8.4 с) | ~1.2–1.3 с |
| P0 (TokenCounter + playwright + media + провайдеры) | **~2.0–2.5 с** | **~0.25–0.35 с** |
| P0+P1 (pdfjs, крипто, скиллы) | **~1.0–1.5 с** | ~0.25–0.35 с |

Немедленные workaround'ы для пользователя без правки кода:
- `media.enabled: false` (или `captureEnabled: false`) в `config/media.json` — минус ~0.8–1 с и
  прекращение фонового запуска PowerShell каждые 2 с;
- временно оставить в `provider.entries` только активного провайдера — при одной записи
  блок `probeProviders` не выполняется, экономится ~9 `TokenCounter` (~2.5–3 с),
  но это ломает переключение провайдеров в UI/REPL.

## 6. Проверка после внедрения

- Целевые тесты: `bun test tests/llm/... tests/core/... tests/module...`
  (новые: ленивость/шаринг `TokenCounter`; `driver` не грузит playwright до вызова;
  `MediaModule.setup` не ждёт `poll`; legacy-расшифровка конфига; скан скиллов).
- `bun run quality`; для UI/REPL — живой прогон `bun run mma` с логом времени до prompt
  и проверкой отсутствия `playwright`/PowerShell-процессов на холостом старте.
- Сравнить `bun --cpu-prof-md` до/после на том же профиле конфига.
