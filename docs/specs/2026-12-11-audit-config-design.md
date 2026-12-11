# Аудит config/build: fail-closed политика, атомарный staging, честный реестр

**Дата:** 2026-12-11 · **Статус:** draft (patch-level) · **Ветка:** `fix/audit-config` ·
**Задача:** `21IYK3`

## 1. Контекст

Аудит 2026-12-11 нашёл набор точечных расхождений между заявленным контрактом и кодом в
`build`/`config`/веб-настройках. Это не смена архитектуры: каждый пункт — патч, который
восстанавливает уже записанное правило. `src/config/persist.ts` и `src/config/redact.ts`
исключены — они принадлежат задаче security-p0.

## 2. Инварианты, которые восстанавливаются

1. **Fail closed на битом managed-манифесте** (INV-BC-9). Наличие `.mma/build.yaml`,
   который не проходит схему, — отказ `read-only` + аудит, а не «манифеста нет».
2. **Атомарная поставка edition** (W-BC4). Провал сборки не уничтожает предыдущий
   артефакт: staging → swap → cleanup.
3. **Один источник правды для настроек** (AGENTS.md). `PANEL_SECTIONS` не ссылается на
   несуществующие ключи; гейт проверяет **все** панели, а не только Security.
4. **Опциональная строка = allowEmpty.** Фабрика `strOpt` объявляет `allowEmpty`, а не
   полагается на спред в одном файле.
5. **Профиль видит модульные ключи на boot** (INV-21). Статический каталог ключей,
   объявленных модулями, регистрируется до применения config profile.
6. **Единая семантика порядка слоёв** (INV-BC-3). `validate.ts` и `profile-conflicts.ts`
   используют один helper: `(originRank, order)`; конфликт — только при разных значениях.
   Пустой `modules.include` означает «все модули», а не «нет критических».
7. **deepMerge не проводит прототип.** `__proto__`/`constructor`/`prototype` из источника
   игнорируются.
8. **Честные причины и значения реестра.** Managed-блок записи возвращает свою причину
   (`read-only` / `model-not-allowed`), `modelLoad.evalBatchSize` живёт в `DEFAULTS`,
   `latest.json` не смешивает версии фрагментов, getters не мутируют конфиг.

## 3. Решения по пунктам

### 3.1. `src/modules/build/policy-load.ts`

`readManifest` возвращает `{ manifest, issues }`. Если манифест не нормализовался —
`failure("invalid-package", "build manifest invalid: <issues>")`; состояние `read-only`,
audit-запись. Отсутствие файла по-прежнему `{ state: null, audit: null }`.

### 3.2. `scripts/stage-edition.ts`

Порядок: собрать `${outDir}.staging` → записать `edition.json` → если `outDir` есть,
переименовать его в `${outDir}.old` → переименовать staging в `outDir` → удалить `.old`.
Ошибка на любом шаге: staging удаляется, при неудачном swap `outDir` возвращается из `.old`.
Старый артефакт не удаляется до успешной сборки.

### 3.3. Веб-настройки

`sessionIsolation.isolatePlugins` удалён из `PANEL_SECTIONS` (ключа нет в схеме).
`tests/webui-settings-ia.test.ts` проверяет, что **каждый** ключ каждой панели
резолвится в реестре.

### 3.4. Реестр

- `strOpt` → `allowEmpty: true`.
- `modelLoad.evalBatchSize: 512` добавлен в `DEFAULTS.modelLoad`; getter читает
  `DEFAULTS`, а не литерал.
- `managedConfigWriteRejection` возвращает `read-only` | `model-not-allowed`; реестр
  отдаёт эту причину как есть (`ConfigErrorReason` расширен `model-not-allowed`), CLI и
  веб переводят её отдельной строкой.
- Getter'ы `security.dataPolicy.*` читают `c.security?.dataPolicy ?? DEFAULT_DATA_POLICY`
  и не создают гнёзда при чтении.

### 3.5. Boot-профиль и модульные ключи

`applyConfigProfileAtBoot` перед резолвом регистрирует статический каталог ключей,
объявленных модулями (`EXECUTION_CONFIG_KEYS`; каталог — `profile-keys.ts`). Регистрация
идемпотентна: тот же объект дефа повторно не считается коллизией.

### 3.6. Валидация манифеста

- `modules.include: []` — «все модули»; критические не требуют явного перечисления.
- Общий helper `findLayerConflicts(layers, rank)` в `src/config/layer-conflicts.ts`:
  managed против локального — `managed-conflict`; внутри одного `(originRank, order)`
  разные значения — `key-conflict`. `validate.ts` и `profile-conflicts.ts` только
  адаптируют результат в свои типы issue.

### 3.7. `src/config/utils.ts`

`deepMerge` пропускает ключи `__proto__`, `constructor`, `prototype` на всех уровнях.

### 3.8. `scripts/build-manifest.ts`

Фрагменты обязаны иметь `version`, равный `package.json`; иначе сборка `latest.json`
падает с ошибкой (никакого «последний фрагмент победил»).

## 4. Гейты

- `bun test tests/config tests/build tests/webui-settings-ia` — целевые.
- `bun run quality` + version-гейты (`tests/version-beta.test.ts`,
  `tests/arch/release-branches.test.ts`).
- Новые проверки: fail-closed boot-политики и preserve-old-artifact в
  `tests/build/*.test.ts`; IA всех панелей в `tests/webui-settings-ia.test.ts`;
  `deepMerge`-прототип, причина managed-блока, чистый getter, `evalBatchSize` в
  `tests/config/registry.test.ts`; include/order в `tests/build/validate.test.ts`.
