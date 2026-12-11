# Security P0: grep RCE, plaintext config secrets, plugin tool declarations

**Дата:** 2026-12-11 · **Задача:** `QRLI22` · **Ветка:** `fix/audit-security-p0`

Пять дефектов одного класса: проверка безопасности либо не доходит до точки
исполнения, либо обходится формой входа. Цель — не косметика, а закрыть путь
воздействия и поставить гейт, который падает без исправления.

## 1. Текущее поведение и дефекты

### D1 — RCE через `grep`: паттерн попадает в argv позиционным аргументом

`src/tools/grep-tool.ts:132-133`:

```ts
const rgArgs = ["-n", "--with-filename", pattern, searchPath];
const grepArgs = ["-rn", pattern, searchPath];
```

`pattern` — произвольная строка от модели. ripgrep разбирает аргументы до первого
позиционного пути, поэтому паттерн, начинающийся с `-`, становится опцией.
`--pre=<команда>` заставляет rg исполнять внешнюю команду-препроцессор на каждом
файле; `--hostname-bin`, `--search-zip` и т.п. дают тот же класс.

**Repro:** `grep` с `pattern: "--pre=calc.exe"` и непустым `path` в каталоге с
файлами — rg запускает препроцессор. Через JS-фолбэк дефект не воспроизводится:
там паттерн компилируется как `RegExp`.

**Инвариант:** аргумент данных никогда не занимает позицию опции. Для этого у
rg/grep есть `-e <pattern>` (паттерн привязан к флагу) и `--` (конец опций).

### D2 — `persistConfigChange` пишет домен открытым текстом

`src/config/persist.ts:51-54`:

```ts
const file = getDomainFilePath(configDir, domain);
mkdirSync(dirname(file), { recursive: true });
const subset = extractDomain(stripEnvOverrides(config), domain);
writeFileSync(file, JSON.stringify(subset, regexReplacer, 2), "utf-8");
```

Путь полного сейва (`saveConfig` → `saveDomainFiles`, `src/config/domains.ts:152-175`)
делает три вещи, которых здесь нет:

1. `encryptDomain` (`src/config/domains.ts:183-195`) — шифрует `apiKey`, `token`,
   `webhookSecret`, `tls.key` через `ConfigEncryptor`;
2. `writeFileAtomic` (`src/config/domain-io.ts:85-109`) — tmp → fsync → rename;
3. `mergeThreeWay` (`src/config/domain-io.ts:51-72`) — не затирает чужую правку.

`persistConfigChange` — основной путь веба/CLI/сервиса для одного ключа, поэтому
секреты, изменённые через эти поверхности, оказываются на диске plaintext, а
обрыв записи оставляет обрезанный JSON.

**Repro:** `persistConfigChange(config, "provider.apiKey", …)` → в
`config/provider.json` виден `sk-…`; `grep sk- ~/.mma/config/provider.json` находит.

### D3 — `webhookSecret` не в списке секретов redact

`src/config/redact.ts:3-13` перечисляет `token/secret/password/webhookUrl`, но не
`webhookSecret`. Через `serializeConfigForWire` (`GET /api/config`) и
`redactConfigSecrets` (REPL, service API, `config-profile.state.json`)
HMAC-секрет webhook уходит значением. `profile-validation.ts:21` и
`modules/build/secrets.ts:17` уже знают это имя — расхождение источников правды.

### D4 — plugin-тул без `security` обходит enforcement

`src/modules/plugins/tool-defs.ts:79-92` (`definitionProblem`) проверяет name,
description, parameters, handler — и пропускает определение без `security`.
Дальше `src/tools/executor-policy.ts:56` читает `tool.security.caps` без
optional chaining: read-only режим падает `TypeError`, а `executor-security.ts`
использует `tool.security?.pathArgs` и молча не применяет scope/SSRF.

**Repro:** плагин отдаёт `{ name, description, parameters, handler }` без
`security`; при `managedPolicy.mode === "read-only"` вызов бросает исключение
вместо отказа, а при обычном режиме проверки путей пропускаются.

### D5 — `sensitive-paths` не раскрывает домашние ссылки

`sensitive-paths.ts:14-17` раскрывает только `${MMA_CONFIG_DIR}`, а
`sensitivePathReason` (`:51-84`) сразу делает `resolve(baseDir, target)`.
`~/.mma/sessions/...`, `$HOME/.mma/...`, `%USERPROFILE%\.mma\...` остаются
относительными путями внутри workspace: проверка containment не срабатывает.
Это не sandbox (граница — пользователь/контейнер), но заявленная защита
конфиг-каталога обходится тривиальной формой записи.

## 2. Изменения по файлам

### `src/tools/grep-tool.ts`

- `buildSearchArgs` (сделать экспортируемой для теста):
  - rg: `["-n", "--with-filename", "-e", pattern]` + include + `["--", searchPath]`;
  - grep: `["-rn", "-e", pattern]` + include + `["--", searchPath]`.
- `runGrepEngines`: до построения argv отклонить паттерн, начинающийся с `-`,
  результатом `{ success: false, output: t("error.grep_failed", { message }) }`.
  Это второй слой: даже если `-e`/`--` когда-то потеряются, опция не станет
  паттерном.
- Include-аргумент остаётся значением флага (`-g`, `--include`) и не может
  сместиться в позицию опции.

### `src/config/domains.ts` + `src/config/persist.ts`

- Новый экспорт `writeDomainSubset(configDir, domain, subset)` в `domains.ts`:
  читает `theirs`, берёт `base` из снимка, `mergeThreeWay`, `encryptDomain`,
  `writeFileAtomic`, обновляет снимок домена. `saveDomainFiles` использует тот
  же путь для каждого домена (один writer, без дублирования шифрования/merge).
- `persistConfigChange` вместо `mkdir/writeFileSync` вызывает
  `writeDomainSubset`. `VERSIONS` и fallback на полный сейв сохраняются.
- Итог: любая запись домена — encrypt + atomic + three-way merge.

### `src/config/redact.ts`

- `SECRET_KEYS` + `webhookSecret`.

### `src/modules/plugins/tool-defs.ts` + `src/tools/executor-policy.ts`

- `definitionProblem` возвращает `"needs security.caps"` для определения без
  объекта `security` или без массива `caps`. Вклад плагина отбрасывается с
  диагностикой `invalid`, как уже делается для отсутствующего handler.
- `managedPolicyRejection`: `isMutatingCapability(tool.security?.caps ?? [])` —
  malformed определение не роняет ход, а read-only не пропускает его как
  «немаркирующее».
- `src/modules/plugins/drafts-render.ts`: сгенерированный capability-тул получает
  `security.caps`, выведенные из `spec.permissions` (`fs:read` → `{fs:"read"}`,
  `fs:write` → `{fs:"write"}`, `process` → `{proc:true}`, `network` →
  `{net:true}`; остальные — без cap), чтобы черновики не теряли тулы после
  ужесточения.

### `src/modules/security/sensitive-paths.ts`

- `expandHomeVars`: `~`, `~/`, `~\`, `$HOME`, `${HOME}`, `$USERPROFILE`,
  `${USERPROFILE}`, `%USERPROFILE%` → `homedir()`; регистронезависимо для
  переменных. Применяется в `sensitivePathReason` до `resolve`/`realWithTail`.
- Порядок: `expandConfigVars` → `expandHomeVars` → containment/symlink-проверка.
- `sensitiveCommandReason` наследует поведение: токен с `~`/`$HOME` уже содержит
  разделитель и попадает в проверку.

## 3. Тесты (каждый падает без правки)

| Файл | Проверка |
| --- | --- |
| `tests/grep-tool.test.ts` | `buildSearchArgs` ставит `-e` перед паттерном и `--` перед путём; handler отклоняет `--pre=…` без запуска движка |
| `tests/config/persist-domain.test.ts` | `persistConfigChange` для `provider.apiKey`: на диске нет plaintext, `loadConfig` возвращает исходный секрет, чужой ключ домена не потерян |
| `tests/config/redact.test.ts` | `service.webhookSecret` маскируется в `redactConfigSecrets` и `serializeConfigForWire`; пустой остаётся пустым |
| `tests/plugin-tools.test.ts` | плагин с тулом без `security.caps` не попадает в реестр, причина `invalid` содержит `security` |
| `tests/tools/managed-policy.test.ts` | read-only не бросает на определении без `security`, а блокирует/пропускает по консервативному правилу |
| `tests/security/sensitive-paths.test.ts` | `~/.mma/sessions/...`, `$HOME/.mma/...`, `%USERPROFILE%\.mma\...` блокируются при `MMA_CONFIG_DIR = ~/.mma` |

## 4. Риски и совместимость

- **Плагины без `security`** перестают вносить тулы. Это намеренный fail-closed:
  молчаливый обход enforcement хуже, чем видимая диагностика. Встроенные
  плагины тулов не отдают; черновики получают cap из `permissions`.
- **`persistConfigChange` теперь шифрует**, как полный сейв. Конфиг без ключа
  шифрования деградирует так же, как `saveDomainFiles`: warn + запись открыто.
- **`~`/`$HOME`** раскрываются только для проверки пути; менять `baseDir`/scope
  не нужно — проверка остаётся read-only.
- **Grep**: `-e`/`--` меняют argv, но не семантику паттерна; JS-фолбэк не тронут.
- CHANGELOG не трогаем (правило 10 AGENTS.md).
