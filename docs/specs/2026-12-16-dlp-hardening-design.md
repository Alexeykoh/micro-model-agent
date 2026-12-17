# DLP hardening: field-aware, response-side, custom rules и policy actions

**Дата:** 2026-12-16 · **Ветка:** `feat/dlp-hardening` · **Статус:** реализовано
**Связанные документы:** [corporate data policy](./2026-10-19-corporate-data-policy-design.md) ·
[DLP transparency](./2026-11-02-dlp-transparency-and-coverage-design.md) ·
[local provider taint](./2026-11-02-local-provider-taint-design.md) ·
[DLP relative paths](./2026-11-16-dlp-relative-workspace-paths-design.md)

---

## 1. Проблема и цель

Текущий слой `security.dataPolicy` силён в egress-архитектуре (единые точки E1/E2,
типизированные токены, fail-closed, taint, обфускация), но отстаёт от практик
корпоративного DLP 2024–2026 в пяти местах:

1. **Нет field-aware классификации.** `{"password":"hunter2"}` и
   `{"userName":"alice"}` не распознаются по имени поля; JSON-секрет с кавычками
   вокруг ключа пропускается текстовым правилом `key=value`.
2. **Нет response-side защиты.** Ответ провайдера не проверяется перед возвратом
   в контекст/UI: модель может повторить секрет или секретный термин.
3. **Нет кастомных детекторов и exact-match словарей.** Все паттерны зашиты в код;
   внутренние идентификаторы, имена сотрудников и клиентов нельзя добавить без
   релиза.
4. **Нет action ladder.** Доступны только «маскировать» и глобальный
   `failClosed`; нет режима аудита (simulation/dry-run), блокировки по классу,
   отдельного порога уверенности по классу.
5. **Остаточные дыры покрытия/тестов:** MCP-аргументы без `pathArgs`, подстановки
   bash `$(...)`, вакуумный symlink-тест, отсутствие теста `web_search` failClosed,
   нет единого canary-корпуса.

**Цель:** довести полноту и качество DLP до уровня не ниже 8/10 по архитектуре,
детекции, управлению политиками, приватности логов и response-side защите.

**Не входит в эту работу (осознанные residual risks):** ML/NER-модель для имён и
адресов, OCR изображений/PDF, внешние EDM-базы > списка терминов, per-user/tenant
identity-политики и UI override с обоснованием. Для имён/адресов закрываем
field-aware-поля и `sensitiveTerms`; OCR/ML отмечены в документации как предел.

---

## 2. Контракт конфигурации

Новые ключи `security.dataPolicy.*` (все с эффектом `provider.rebuild`):

| Ключ | Тип | Дефолт | Смысл |
|---|---|---|---|
| `mode` | enum `enforce\|audit` | `enforce` | `audit` — только детектировать и писать метрики/аудит, не менять payload и не блокировать (dry-run) |
| `classActions` | json `{class: action}` | `{}` | Действие по классу: `allow`, `audit`, `redact`, `block` |
| `confidenceOverrides` | json `{class: number}` | `{}` | Порог уверенности по классу (0.05–0.9), перекрывает `minConfidence` |
| `sensitiveFields` | list | `[]` | Доп. имена полей, значения которых считаются PII (glob `*`/`?`, регистронезависимо) |
| `secretFields` | list | `[]` | Доп. имена полей, значения которых считаются секретами (маскируются всегда) |
| `sensitiveTerms` | list | `[]` | Exact-data-match словарь: строки, которые маскируются как PII (имена, внутренние id); длина ≥3 |
| `customRules` | json array | `[]` | Кастомные regex-детекторы: `{name, pattern, flags?, dataClass?, confidence?}` |
| `responseScan` | bool | `true` | Сканировать ответ провайдера перед отдачей в контекст/UI |
| `responseClasses` | list | `["secret"]` | Классы, которые вырезаются из ответа провайдера |

Валидация при записи конфига:
- `classActions` — объект, ключи только из `DataClass`, значения только
  `allow|audit|redact|block`.
- `confidenceOverrides` — объект, ключи только из `DataClass`, значения 0.05–0.9.
- `customRules` — массив ≤64 правил; `name` 1–64 символа; `pattern` 1–500;
  `flags` только из `ims u`; `dataClass` из допустимых (по умолчанию `pii`);
  `confidence` 0.05–1 (по умолчанию 0.85); regex компилируется.
- `responseClasses` — только допустимые `DataClass`.

Все новые поля обязательны в `DataPolicyConfig` с дефолтами в
`DEFAULT_DATA_POLICY` (single source, merge в `src/config/security.ts`).
Невалидный конфиг, прочитанный в обход валидации, не должен ронять процесс:
детектор кастомных правил ловит ошибку компиляции и игнорирует битое правило,
оставляя диагностику.

---

## 3. Field-aware DLP (INV-DLP-F1…F5)

**Определение.** Детектор `fields` классифицирует **значения** по имени поля
объекта или по идентификатору в тексте; ключи объектов, имена тулов и
JSON-схемы неприкосновенны.

Правила:
- **F1. Объекты.** При обходе `projectDeep` для строкового значения, лежащего
  под ключом поля, имя ключа (и родительский контекст для массивов) проверяется
  по встроенному словарю и `sensitiveFields`/`secretFields`.
  - Секретные поля: `password`, `passwd`, `pwd`, `secret`, `token`,
    `access_token`, `refresh_token`, `api_key`, `apikey`, `client_secret`,
    `private_key`, `authorization`, `credentials`, `cookie`, `session_key`.
  - PII-поля: `fullName`, `full_name`, `fio`, `lastName`, `last_name`,
    `firstName`, `first_name`, `middleName`, `middle_name`, `surname`,
    `givenName`, `familyName`, `userName`, `username`, `login`, `email`,
    `e-mail`, `mail`, `phone`, `phoneNumber`, `mobile`, `tel`, `passport`,
    `passportNumber`, `snils`, `inn`, `ogrn`, `unp`, `iban`, `cardNumber`,
    `creditCard`, `address`, `street`, `addr`, `birthDate`, `birthday`, `dob`,
    `dateOfBirth`.
  - Значение маскируется целиком; для секрета — `[SECRET]` (без токенизации),
    для PII — маска/токен по общим правилам. Значения-маски и пустые строки
    идемпотентны.
  - Рекурсия: массив строк под чувствительным полем (`phones: [...]`)
    наследует классификацию; вложенный объект — по своим ключам.
- **F2. Текст/код.** Детектор `fields` распознаёт в тексте:
  - JSON-пары `"key": "value"` / `'key': 'value'` для тех же полей;
  - присваивания `key = "value"` / `key: value` для секретных и PII-полей.
  Для секретных полей значение принимается по форме (как `looksSecret`),
  с исключением сравнений (`===`, `!==`, `=>`) и идентификаторов процесса/типа.
- **F3. Идентификаторы.** Имена ключей, `name`/`function.name` тулов, ключи
  JSON-схем, `role`, `id`, `type` не редактируются. `name` не входит в
  встроенный PII-словарь (слишком общий); для пользовательских схем есть
  `sensitiveFields`.
- **F4. Trust.** Field-aware подчиняется тем же правилам, что и остальные
  классы: внешний недоверенный egress маскирует PII, доверенный/локальный
  видит оригиналы; секреты маскируются всегда (если `egress.secrets` не
  выключен и действие не переопределено).
- **F5. Наблюдаемость.** Находки получают `kind: "field:<field>"` (секреты —
  `secret:field`), попадают в существующие stats/tokens/hits без оригиналов.

---

## 4. Кастомные детекторы и EDM-lite

- **`sensitiveTerms`** — точное совпадение (case-insensitive, Unicode-границы,
  `term` → `pii`, confidence 0.95). Пустые и короче 3 символов игнорируются;
  список ≤256. Это EDM-lite для имён, логинов, названий проектов и внутренних
  идентификаторов.
- **`customRules`** — regex-правила с явным `dataClass` и confidence. Детектор
  прогоняет правила по тексту (с лимитом 100k символов), результат проходит
  общий `dedupe` (secret > path > machine/env > pii). Ошибка компиляции
  правила не роняет классификацию; правило пропускается.
- Оба детектора работают на E1, E2, outbound (web_search/MCP/webhooks) и в
  response-scan через общий `classify`/`projectText`.

---

## 5. Policy actions (INV-DLP-A1…A5)

**Действия:** `allow` (не трогать), `audit` (детектировать, писать метрики/аудит,
но не менять и не блокировать), `redact` (маскировать/токенизировать),
`block` (прервать egress).

- **A1. Приоритет:** `classActions[class]` перекрывает `egress.*`-флаг в
  сторону более строгого/явного решения; при `mode: "audit"` все действия
  сводятся к `audit` (глобальный dry-run). Неизвестный класс/действие
  игнорируется.
- **A2. Блокировка:** если для включённого класса на недоверенной цели (или
  секрета на любой цели) найдена находка с действием `block`, guard бросает
  `EgressBlockedError` до отправки; диагностика `outcome: "aborted"` с причиной
  `policy block: <class>` без значения. Для `filterClient` заблокированный
  ответ API клиенту не отдаётся.
- **A3. Audit-режим:** payload не изменяется, `changed=false`, но статистика,
  токены и hits считаются и уходят в диагностику (`outcome: "audited"`).
  Turn journal учитывает audited-находки; в summary добавляется флаг
  `audit: true`; egress-sink пишет `dlp_audit` в audit.jsonl и событие
  безопасности без payload.
- **A4. Пороги:** для каждого класса действует
  `confidenceOverrides[class] ?? minConfidence`.
- **A5. Fail-closed:** ошибка классификатора при `failClosed: true` по-прежнему
  прерывает egress (`aborted`); в `mode: "audit"` ошибка не блокирует, но
  оставляет запись `passed` с причиной (fail-open с записью, INV-15).

---

## 6. Response-side DLP и anti-exfiltration (INV-DLP-R1…R5)

- **R1. Потоковый ответ провайдера** проходит через `SanitizingProvider`:
  `filterOutputText`/`sanitizeResponse` с hold-back-буфером (хвост 256 символов),
  чтобы секрет, разрезанный между чанками, не проскочил. На `done` буфер
  сбрасывается, порядок чанков и `usage/finishReason` сохраняются.
- **R2. Что вырезается:** классы из `responseClasses` (дефолт `["secret"]`)
  + `sensitiveTerms` (как PII/секретный термин) + скрытые `providerBlockGlobs`
  пути. Маски — необратимые (`[SECRET]`, `[PII]`, `[PATH]`), token id не
  создаются. `tool_call.arguments` прогоняются через ту же проверку (non-stream
  эквивалент) до ре-гидратации.
- **R3. Reasoning-чанки** обрабатываются тем же редактором (секрет не должен
  попадать в лог/контекст).
- **R4. Anti-exfiltration в web UI:** внешние markdown-картинки уже
  блокируются (`md.ts`: `img-src 'self' data: blob:`, внешние `![](url)`
  рендерятся ссылкой); ссылки не открываются автоматически. Ответ провайдера
  дополнительно очищается до записи в SSE/историю. URL/домены намеренно не
  переписываются.
- **R5. Ошибка response-сканирования:** при `failClosed` — прерывание ответа
  (`EgressBlockedError`); иначе ответ проходит без изменений с диагностикой
  `passed` и причиной, без утечки значения в cause.

---

## 7. Покрытие каналов

- **MCP taint.** `tagBlockedFileContent` дополнительно рекурсивно проверяет
  аргументы MCP-тулов (включая вложенные объекты/массивы и `mcp_call.args`) на
  пути под `providerBlockGlobs`; при совпадении вывод помечается
  `file-content` (fail-closed: не объявленный путь больше не обходит тег).
- **Bash substitutions.** `tagShellFileContent` разбирает содержимое `$(...)` и
  обратных кавычек, проверяет токены внутри (с раскрытием переменных/`~`) и
  тегирует вывод. `$(cat ...)` больше не только residual risk.
- **Symlink.** Канонизация пути (`realpath`) уже используется; тест
  `path-policy.test.ts` проверяет `hiddenReason` на symlink-пути, а новый тест
  `file-content-tag` — цепочку symlink → тег `[FILE]` (без вакуумного прохода).
- **web_search failClosed.** Тест `projectSearchQuery` с падающим
  классификатором: при `failClosed: true` запрос заменяется на
  `[query hidden by DLP]`, при `false` — уходит как есть.

---

## 8. Наблюдаемость и метрики

- Диагностика получает `outcome: "audited"`; turn journal показывает найденные
  значения в audit-режиме с флагом `audit: true`.
- В egress-sink `dlp_audit` пишется в audit.jsonl и security events (без
  оригиналов), `dlp_redaction` — как раньше.
- Canary-корпус становится единым тестовым набором (raw/base64/hex/percent/
  double-percent/split/zero-width/fullwidth/гомоглифы/JSON/tools/API/fields/
  custom rules/terms/response), чтобы новое кодирование не обходило слой.

---

## 9. Инварианты, которые нельзя нарушить

1. **Один путь редакции:** `projectText`/`projectDeep` (плюс response-путь,
   который использует тот же `classify` и маски). Точечных проверок в хендлерах
   нет.
2. **Ключи/идентификаторы не маскируются:** имена полей, имена тулов, ключи
   JSON-схем неприкосновенны (INV-DLP-9 расширяется на field-aware).
3. **Никаких оригиналов в логах/диагностике:** `EgressHit.replacement`,
   `preview`, `cause` не содержат значений; token id наружу не уходят.
4. **Fail-closed по умолчанию:** ошибка классификатора не выпускает egress;
   fail-open всегда оставляет запись с причиной.
5. **Секреты — жёстче остальных классов:** по умолчанию маскируются даже для
   доверенного провайдера; `classActions.secret = "block"` переводит в блок.
6. **Совместимость:** при пустых новых списках и `mode: "enforce"` прежнее
   поведение сохраняется; новые детекторы расширяют редакцию только там, где
   это безопасно (field-aware и JSON-секреты).

---

## 10. Проверка

- Юнит-тесты: `tests/security/dlp-field-aware.test.ts`,
  `dlp-custom-rules.test.ts`, `dlp-policy-actions.test.ts`,
  `dlp-response-scan.test.ts`, `dlp-canary-corpus.test.ts`.
- Обновлённые тесты: `data-policy-effects` (число ключей), `path-policy`
  (symlink), `file-content-tag-*`, `outbound-projection`, `sanitizing-provider`,
  `webui-egress-*`.
- Гейты: `bun test tests/security tests/config/data-policy-effects.test.ts
  tests/docs-link-check.test.ts tests/i18n.test.ts`, `bun run quality`.
