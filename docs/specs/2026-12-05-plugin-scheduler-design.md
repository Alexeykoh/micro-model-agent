# Планировщик заданий для плагинов MMA

**Дата:** 2026-12-05 · **Ветка:** `feat/plugin-scheduler` · **Статус:** контракт до кода

## 1. Контекст и цель

У плагинов MMA есть хуки жизненного цикла, тулы, настройки и UI-блоки, но нет способа
исполнить код **по расписанию**. Плагин может реагировать на ход пользователя, но не может
сказать «каждое утро в 9:00 собрать отчёт» или «раз в 5 минут опросить API».

Цель — добавить в MMA планировщик, в который плагин регистрирует **callback с расписанием**,
и MMA вызывает его по срабатыванию. Задания переживают перезапуск процесса и не требуют
активной сессии (работают в `mma web`, `mma serve`, REPL).

Решения зафиксированы в чате 2026-12-05: исполняется код плагина; поддерживаются и интервал,
и cron; задания сохраняются в отдельный jobs-файл; управления пользователем нет — только API
плагина; регистрация в новом хуке `onLoad`.

## 2. Что не делается

- **CLI/веб-интерфейс управления** (`mma schedule …`, панель в `mma web`) — не входит в скоуп.
  Плагин управляет заданиями программно; пользователь видит их только в логе и в `plugins list`.
- **Запуск агента по расписанию как отдельный тип задания.** Плагин может вызвать
  `ctx.hostBridge.submit()` из callback — этого достаточно; отдельный `prompt`-тип не нужен.
- **Песочница для плагинов.** Плагин — доверенный in-process код; `permissions` остаётся
  декларацией для показа (`docs/plugins.md:186-187`). Бюджет вызовов модели — guardrail для
  честного плагина, а не enforcement (см. §7).
- **Распределённый планировщик** на несколько машин. Lock — локальный, на один config dir.

## 3. Публичный контракт

### 3.1 Хук `onLoad`

В `AgentPlugin` (`src/modules/types.ts`) добавляется:

```ts
onLoad?(ctx: PluginHookContext): void | Promise<void>;
```

Вызывается **один раз при регистрации плагина**, до создания сессий. Это единственное место,
где плагин регистрирует задания. `onUnload` по-прежнему вызывается при выгрузке; планировщик
дополнительно сам отменяет задания владельца (§5.4).

`onLoad` получает контекст с `ctx.scheduler` и `ctx.settings`, но **не** с `ctx.hostBridge`:
мост аттачится позже (`src/cli/repl.ts:171-174`). Callback получает свежий контекст в момент
тика через `withExtras` (`src/modules/plugins/dispatch.ts:118-143`).

### 3.2 `ctx.scheduler`

```ts
export interface PluginJobSpec {
  /** Локальный id, ^[a-z0-9][a-z0-9._-]{0,63}$; полный ключ — `<plugin>.<id>`. */
  id: string;
  /** Ровно одно из every / cron. `every`: `/^\d+(ms|s|m|h)$/` или число мс (мин. 1000). */
  every?: string | number;
  /** Cron 5 или 6 полей (croner). */
  cron?: string;
  /** IANA-таймзона, по умолчанию 'UTC'. */
  timezone?: string;
  /** 'skip' (по умолчанию) — не запускать, пока предыдущий тик in-flight. */
  overlap?: "skip" | "allow";
  /** Таймаут callback, по умолчанию 60000, максимум 300000 мс. */
  timeoutMs?: number;
  /** Обязателен, если callback вызывает модель через hostBridge.submit(). */
  sessionId?: string;
  callback: (ctx: PluginHookContext) => void | Promise<void>;
}

export interface PluginJobInfo {
  id: string;
  key: string;
  plugin: string;
  schedule: { every?: string | number; cron?: string; timezone: string };
  enabled: boolean;
  state: "active" | "paused" | "orphan" | "in_flight" | "in_flight_turn";
  lastRunAt?: string;
  nextRunAt?: string;
  runs: number;
  errors: number;
}

export interface PluginScheduler {
  register(spec: PluginJobSpec): string;   // полный ключ
  cancel(id: string): boolean;             // id в рамках плагина-владельца
  pause(id: string): boolean;
  resume(id: string): boolean;
  run(id: string): Promise<void>;          // ручной тик, тот же путь, что и по расписанию
  list(): PluginJobInfo[];                 // только задания плагина-владельца
}
```

Методы принимают локальный `id`; диспетчер подставляет имя плагина, поэтому плагин не может
управлять чужими заданиями. `register` с уже существующим ключом обновляет spec и сохраняет
`runs`/`lastRunAt` — это и есть точка восстановления callback после перезапуска.

### 3.3 Право `schedule`

В `PluginPermission` (`src/modules/types.ts`) добавляется `"schedule"`. Как и остальные права,
оно **декларативное**: показывается в `mma plugins list` и вкладке Plugins, не ограничивает код.
Плагин без него может зарегистрировать задание (запрет был бы иллюзорным), но в логе появляется
`warn` — это сигнал пользователю, а не песочница.

### 3.4 Ключи конфига

Объявляются в `src/config/registry-extra-*.ts`, значения — в `DEFAULTS`
(`src/config/defaults.ts`). Панель настроек **не добавляется**: управление только через API
плагина и конфиг-файл.

| Ключ | Тип | Дефолт | Смысл |
|---|---|---|---|
| `plugins.scheduler.enabled` | bool | `true` | Master-switch планировщика |
| `plugins.scheduler.maxJobs` | int | `50` | Лимит заданий глобально |
| `plugins.scheduler.minIntervalMs` | int | `1000` | Минимальный интервал / частота cron |
| `plugins.scheduler.maxModelCallsPerRun` | int | `3` | Лимит `submit()` на один тик |
| `plugins.scheduler.maxModelCallsPerHour` | int | `20` | Лимит `submit()` на задание в час |
| `plugins.scheduler.lockStaleMs` | int | `10000` | Stale-порог лока (`update = stale/2`) |

### 3.5 Формат jobs-файла

`<MMA_CONFIG_DIR>/scheduler.json`. Путь — константа, не выводится из данных плагина.

```json
{
  "version": 1,
  "jobs": [
    {
      "key": "daily-report.digest",
      "plugin": "daily-report",
      "schedule": { "cron": "0 9 * * *", "timezone": "UTC" },
      "enabled": true,
      "overlap": "skip",
      "timeoutMs": 60000,
      "sessionId": "sess_…",
      "lastRunAt": "2026-12-05T09:00:00.000Z",
      "runs": 12,
      "errors": 0
    }
  ]
}
```

В файле **только данные**: нет callback, параметров, токенов и секретов. Секреты живут в
настройках плагина с `secret: true`. `version` позволяет миграцию; при неизвестной версии
планировщик fail-closed (задания не исполняются, diagnostic).

## 4. Архитектура

Планировщик — модуль в `src/modules/plugins/scheduler/` (не новое ядро): его можно отключить,
MMA продолжает работать. Файлы, каждый ≤300 строк:

| Файл | Ответственность |
|---|---|
| `types.ts` | `PluginJobSpec`, `PluginJobInfo`, `PluginScheduler`, `SchedulerJobRecord` |
| `store.ts` | Чтение/валидация/атомарная запись `scheduler.json`, лимиты, fail-closed |
| `cron.ts` | `croner` + свой guarded-таймер для `every`; `nextRun()` строго после `now` |
| `lock.ts` | `proper-lockfile`: владелец тикает, остальные — standby |
| `model-guard.ts` | Guard-прокси `hostBridge` с лимитами и событийным аудитом |
| `scheduler.ts` | Реестр заданий, тики, overlap, timeout, изоляция ошибок |
| `module.ts` | Регистрация в `ModuleHost`: setup/teardown, one-shot skip |

### 4.1 Жизненный цикл

1. **Bootstrap, фаза модулей.** `module.ts` проверяет `isOneShotMode()`
   (`src/core/bootstrap/state.ts:87`): в one-shot планировщик **не поднимает таймеры и не берёт
   лок**, но `ctx.scheduler` остаётся доступен в режиме «только хранилище» — `register/cancel/
   pause/resume/list` читают и пишут jobs-файл, `run()` бросает ошибку. Это убирает гонку за лок
   при каждом `mma "<промпт>"`.
2. **Setup.** Читается jobs-файл; невалидный → fail-closed + diagnostic. Плагины в `onLoad`
   регистрируют задания: по ключу находится запись из файла, к ней привязывается callback.
   Задания без живого владельца остаются `orphan` и не исполняются.
3. **Lock.** `proper-lockfile.lock(configDir/scheduler.json, { stale: 10000, update: 5000,
   retries: 0, onCompromised })`. Владелец поднимает таймеры; standby раз в 5 с делает
   `check()` и при свободном локе пытается `lock()`. Атомарный `mkdir` гарантирует одного
   победителя. `onCompromised` логирует diagnostic и уводит в standby — **не бросает**
   (дефолт библиотеки убил бы процесс).
4. **Тик.** Свежий контекст плагина через `withExtras`; `overlap: "skip"` по умолчанию;
   `Promise.race` с таймаутом; ошибка изолируется по образцу `safeInvoke`
   (`src/modules/plugins/manager-catalog.ts:181`).
5. **Teardown.** `ModuleHost.dispose()` (`src/core/agent/surface.ts:214`) вызывает
   `teardown()` модуля: гасятся все таймеры, снимается лок. Вызов fire-and-forget ⇒ teardown
   идемпотентен. `unref` **не используется** (в документации croner он не поддерживается в Bun) —
   висящего процесса не будет, потому что владелец таймеров всегда их снимает.

### 4.2 Восстановление после перезапуска

Пропущенные тики **не проигрываются**: следующий тик считается строго после `now` через
`nextRun()`. `lastRunAt` в jobs-файле — только для аудита. Задание с истёкшим `sessionId`
переходит в `orphan` с warn, а не исполняется в чужую сессию.

## 5. Безопасность

| Угроза | Мера |
|---|---|
| Подмена jobs-файла → DoS | Валидация схемы + `version`, fail-closed на битый JSON, лимиты `maxJobs`/`minIntervalMs`, атомарная запись tmp→rename (как `src/modules/skills/usage.ts:78-82`), путь из константы |
| Перекрытие тиков | `overlap: "skip"` по умолчанию; `allow` — явный opt-in |
| Висячий callback | `Promise.race` + сброс in-flight + diagnostic; сам JS-код остановить нельзя (ограничение зафиксировано) |
| Ошибка callback | Изоляция `safeInvoke`: `module/operation/kind/cause`, остальные задания продолжают идти |
| Утечка при reload/unload | Авто-отмена заданий владельца при unload, не полагаясь на `onUnload`; сироты при старте → `orphan` + warn |
| Двойное исполнение CLI + web + serve | `proper-lockfile` с heartbeat и standby-перехватом; one-shot не участвует |
| DST / часовые пояса | Явный `timezone` (UTC по умолчанию), `nextRun()` строго после `now` |
| Секреты в jobs-файле | Только данные; параметры и токены — в настройках плагина с `secret: true` |
| Коллизии / traversal id | Валидация `^[a-z0-9][a-z0-9._-]{0,63}$`, ключ `<plugin>.<id>`, методы скоупируются владельцем |
| Права файла | 0600 на POSIX; на Windows — штатные ACL |

## 6. Наблюдаемость

События пишутся через `SessionLogger` с `source: "module:plugins"` и структурой
`module/operation/kind/cause` (INV-13): `scheduler_job_registered`, `scheduler_tick_started`,
`scheduler_tick_finished`, `scheduler_tick_timeout`, `scheduler_tick_error`,
`scheduler_turn_started`, `scheduler_turn_finished`, `scheduler_lock_acquired`,
`scheduler_lock_lost`, `scheduler_job_orphan`. Прямой `console.*` в `src/` запрещён.

## 7. Вызов модели из задания

Плагин может вызвать `ctx.hostBridge.submit()` в callback — это тот же путь, что и ввод
пользователя (`src/core/host.ts:231-243`). Запрет был бы иллюзорным: плагин может импортировать
LLM-клиент напрямую. Поэтому:

- В контексте тика `hostBridge` обёрнут в **guard-прокси**: счётчики на тик и на час, лимиты из
  §3.4. Превышение → ошибка с внятным сообщением. Это guardrail для честного плагина, не
  enforcement; ограничение зафиксировано здесь, а не в реестре долгов.
- Для заданий с вызовом модели требуется явный `sessionId`; без него `submit()` бросает ошибку
  вместо записи в случайную активную вкладку.
- `submit()` резолвится в конце хода и **не отменяется** таймаутом задания. Тик помечается
  `in_flight_turn`, `overlap: "skip"` не допускает второго хода; событийная пара
  `scheduler_turn_started/finished` даёт доказательство в логе.

## 8. Тестирование и гейты

| Файл | Что проверяет |
|---|---|
| `tests/plugin-scheduler-store.test.ts` | Валидация, fail-closed, атомарная запись, лимиты, версия |
| `tests/plugin-scheduler-cron.test.ts` | Интервал/cron, таймзона, `nextRun()` после now, без replay |
| `tests/plugin-scheduler-lock.test.ts` | Исключительность, stale-перехват, снятие в teardown |
| `tests/plugin-scheduler-hooks.test.ts` | `onLoad`, скоупинг `ctx.scheduler`, авто-отмена при unload, сироты |
| `tests/plugin-scheduler-model-guard.test.ts` | Лимиты на тик/час, требование `sessionId`, события |
| `tests/arch/plugin-scheduler-boundaries.test.ts` | Границы модуля, ≤300 строк, владелец у каждого задания |

Новое архитектурное правило получает гейт сразу (AGENTS.md, правило 5): **у каждого задания
обязан быть живой владелец-плагин**; сирота не исполняется. Гейт — в
`tests/arch/plugin-scheduler-boundaries.test.ts`.

Целевые прогоны: `bun test tests/plugin-scheduler* tests/arch/plugin-scheduler-boundaries.test.ts`
и `bun run quality`. Полный `bun test` — только на деплое/релизе.

## 9. Волны реализации

1. **Контракт и хранилище** — `types.ts`, `store.ts`, ключи конфига, тесты store. Результат:
   jobs-файл читается/пишется валидно и fail-closed.
2. **Планировщик** — `cron.ts`, `lock.ts`, `scheduler.ts`, `module.ts`, тесты cron/lock.
   Результат: задания тикают, лок не допускает дублей, teardown гасит таймеры.
3. **Интеграция с плагинами** — `onLoad`, `ctx.scheduler` в диспетчере, `model-guard.ts`,
   право `schedule`, `docs/plugins.md`, тесты hooks/model-guard. Результат: плагин регистрирует
   задание и вызывает модель через guard.

Каждая волна зелёная и откатывается отдельно. Слияние в `dev` — после зелёных целевых тестов
и `bun run quality`.

## 10. Ограничения

- Бюджет вызовов модели обходится прямым импортом LLM-клиента из плагина — это свойство
  in-process модели плагинов, а не дефект планировщика.
- Таймаут не прерывает уже начатый ход агента; он только снимает флаг in-flight тика.
- `proper-lockfile` не защищает от ручного удаления lock-файла и от разных `stale`-значений
  у разных процессов — все процессы MMA используют дефолты из §3.4.
- На Windows нет `chmod 0600`; конфиг-директория считается доверенной.
