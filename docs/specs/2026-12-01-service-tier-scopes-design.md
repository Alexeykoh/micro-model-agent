# Service tier/scopes: проверенный principal и enforcement на маршрутах

**Дата:** 2026-12-01 · **Статус:** target · **Роль:** фундамент authz для [MMA Enterprise](./2026-12-19-mma-enterprise-design.md) v1 · **Ветка:** `feat/service-tier-scopes`
**Долг:** `service-tier-scopes-control-plane` — оплачен 2026-12-01 этой спекой и реализацией
([debt](../agents/debt.md), раздел «Оплачено»).
**Связанные:** [enterprise auth](./2026-11-12-enterprise-auth-design.md) §5–§7,
[monolith split](./2026-11-10-monolith-split-design.md) INV-S11,
[build composition](./2026-11-26-build-composition-design.md) INV-BC-7/10.

## 1. Цель

`mma serve` сегодня не проверяет `tier`/`scopes`: `X-Mma-Tier`/`X-Mma-Scopes` —
недоверенные заголовки, любой, кто прошёл bearer-аутентификацию, получает все
маршруты. В silo-модели (1 процесс = 1 тенант) тариф и права выдаёт control plane,
поэтому нужен **проверенный источник principal → tier/scopes** и enforcement на
маршрутах.

Спека фиксирует:

1. модель доверия и формат principal-токена;
2. какие scopes нужны каким маршрутам;
3. поведение без источника (обратная совместимость);
4. коды ошибок, аудит и fail-closed;
5. что сознательно **не** входит.

## 2. Non-goals

- RBAC-движок (роли, группы, наследование) и OIDC/JWKS/SCIM — это
  [enterprise auth](./2026-11-12-enterprise-auth-design.md) волны 1–2.
- Мультитенантность на процесс: по-прежнему 1 процесс = 1 тенант.
- Квоты/биллинг по tier, UI управления тарифами.
- Подпись policy-пакета (§7 enterprise-auth) — отдельный контракт.

## 3. Модель доверия

**Выбрано: HMAC-SHA256 principal-токен, подписанный control plane.**

Control plane (или ingress, которому он делегирует выпуск) знает shared secret и
выпускает на каждый вызов короткоживущий assertion о principal:

```text
X-Mma-Principal-Token: v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1."+payload))>
```

Почему так:

- **silo не тянет IdP.** Рантайм — один процесс с одним тенантом; ему не нужен
  JWKS/OIDC discovery, чтобы знать «кто и что можно». Подпись проверяется локально.
- **Секрет не в конфиг-файле.** `MMA_SERVICE_PRINCIPAL_SECRET` живёт только в env
  (k8s Secret/secret manager), как требует INV-BC-6. Конфиг-файл и `/config` его
  не содержат.
- **Готово к enterprise auth.** Формат — уже подписанный assertion с `sub/exp`;
  волна 1 заменяет проверку HMAC на JWT/JWKS без изменения маршрутов и guard'а.
- **Совместимо с текущим `service.token`.** Bearer service-token остаётся
  аутентификацией канала control plane → runtime; principal-токен — авторизацией
  вызывающего. Два разных заголовка, две разные проверки.

Отклонено:

- **Маппинг principals→tier в конфиге.** Права меняются control plane'ом, а не
  рестартом процесса; файл маппинга пришлось бы синхронизировать и он бы
  расходился с реальностью.
- **Доверять `X-Mma-Tier`/`X-Mma-Scopes`.** Это и есть долг: заголовок
  подделывается любым клиентом.
- **OIDC/JWKS сейчас.** Нет issuer'а в silo-развёртывании; это волна 1 и
  отдельная спека.

### 3.1. Payload и claims

```jsonc
{
  "iss": "control-plane",          // опц., только для аудита
  "sub": "u-123",                  // обязателен, стабильный id principal
  "tenant": "acme",                // обязателен, если у процесса задан service.tenant
  "tier": "pro",                   // free | pro | enterprise; отсутствует → free
  "scopes": ["read", "write"],     // подмножество read | write | admin
  "iat": 1764547200,               // опц., unix seconds
  "exp": 1764548100                // обязателен, unix seconds
}
```

Правила проверки (на каждый запрос):

| Проверка | Отказ |
| --- | --- |
| префикс `v1`, три части, base64url | `401` invalid token |
| HMAC за константное время | `401` invalid token |
| JSON-объект, непустой `sub`, числа `exp`/`iat` | `401` invalid token |
| `tier` из известного набора (если задан) | `401` invalid token |
| `now ≤ exp` | `401` token expired |
| `iat` не в будущем больше 60 с (clock skew) | `401` invalid token |
| `tenant` совпадает с `service.tenant` процесса | `403 tenant-mismatch` |

TTL задаёт control plane через `exp`; рекомендуется 5–15 минут. Максимальный
срок не зашит: он ограничен политикой выпуска, а не рантаймом.

### 3.2. Секрет

- Имя: `MMA_SERVICE_PRINCIPAL_SECRET` (`MMA_ENV.SERVICE_PRINCIPAL_SECRET`).
- Только env; в `service.*` конфиге и `/config` значения нет.
- Длина ≥ 32 байт; короткий секрет при включённом enforcement — ошибка старта
  (fail closed), а не тихое ослабление.
- Ротация: control plane и рантайм должны принять старый и новый секрет
  одновременно на время окна; v1 поддерживает один секрет (ротация — рестарт
  с новым значением). Двухсекретный режим — расширение формата, не ломает v1.

## 4. Tier → scopes

Tier — потолок прав, scopes — явно выданные права. **Эффективные scopes =
scopes токена ∩ потолок tier**, поэтому `free`-тенант не получает `write`, даже
если control plane по ошибке положил его в scopes.

| tier | потолок |
| --- | --- |
| `free` | `read` |
| `pro` | `read`, `write` |
| `enterprise` | `read`, `write`, `admin` |

Неизвестные значения scopes игнорируются (forward-compatible); неизвестный tier
— отказ `401` (опечатка control plane не должна молча понижать/повышать права).

## 5. Маршруты и scopes

Открытые пути (`/v1/health`, `/v1/ready`, `/healthz`, `/readyz`,
`/v1/openapi.json`, `/v1/docs`) principal-токен не требуют: их дёргает
оркестратор, данных тенанта там нет.

| Scope | Маршруты |
| --- | --- |
| `read` | все `GET`/`HEAD` под `/v1/*`: сессии, задачи, SSE, oversight, host read-панели |
| `write` | `POST /v1/sessions`, `DELETE /v1/sessions/:id`, `POST /v1/sessions/:id/tasks`, `POST /v1/tasks/:id/cancel`, `POST /v1/tasks/:id/answer`, write-действия host-сессий |
| `admin` | мутации процесса/конфига: `POST /v1/host/config`, `/v1/host/setup`, `/v1/host/update*`, `/v1/host/providers*`, `/v1/host/plugins*`, `/v1/host/reload/plugins*`, `/v1/host/mcp*` |

Классификация — по методу и префиксу в одном месте (`authz/scopes.ts`), не
цепочкой `if` по хендлерам. `GET` всегда `read`; неизвестный не-GET маршрут
требует `write` (fail closed), кроме admin-префиксов.

## 6. Поведение

### 6.1. Enforcement выключен (дефолт, обратная совместимость)

`service.authz.enforce = false` — текущий silo-путь не меняется: bearer
`service.token` (если задан) и сверка `X-Mma-Tenant` работают как раньше,
principal-токен не требуется, `X-Mma-Tier`/`X-Mma-Scopes` остаются
audit-метками и прав не дают. Это сохраняет существующие развёртывания и тесты.

### 6.2. Enforcement включён

`service.authz.enforce = true`:

- каждый не-открытый запрос обязан нести валидный `X-Mma-Principal-Token`;
- нет токена → `401 unauthorized`;
- битая подпись/формат/срок → `401 unauthorized` (в `detail` — «invalid» или
  «expired», в аудит — точная причина);
- чужой tenant → `403 tenant-mismatch` до маршрута;
- нет нужного scope → `403 forbidden` с `detail: "required scope: <scope>"`;
- `MMA_SERVICE_PRINCIPAL_SECRET` не задан или короче 32 байт → процесс не
  стартует (ошибка `service.principal_secret_required` / `..._too_short`);
- секрет пропал на живом процессе (пересборка env) → все не-открытые запросы
  `401`, запись в аудит, никакого «работы по старым правилам».

Коды: **401** — не установлен/невалиден/просрочен principal; **403** — principal
известен, но прав/тенанта недостаточно. Тело — `application/problem+json`.

### 6.3. Новые `type`-URI

`https://mma.dev/errors/unauthorized`, `https://mma.dev/errors/forbidden`.
Существующий `tenant-mismatch` переиспользуется. Клиент ветвится по `type`.

## 7. Аудит

- Отказ: событие `warn` в `OutputBus` (`source: module:service`) с метками
  `path`, `reason`, `tenant`, `principal`, `tier`, `scope`. Сырой токен, подпись
  и секрет не пишутся никогда.
- Успешный вызов: principal из проверенного токена попадает в tenant-контекст
  задачи (`service_task` в `session.jsonl`: `tenantId`, `principalId`, `tier`,
  `scopes`), а не из заголовков.
- Заголовок `X-Mma-Principal` при включённом enforcement игнорируется как
  источник `principalId` (audit-метка не повышает доверия).

## 8. Конфиг

| Ключ | Дефолт | Смысл |
| --- | --- | --- |
| `service.authz.enforce` | `false` | требовать проверенный principal-токен и scope на маршрутах |

Секрет — только env `MMA_SERVICE_PRINCIPAL_SECRET`; ключа конфига у него нет.
Env-оверрайд флага не вводится: включение — осознанное действие оператора.

## 9. Файлы

| Файл | Роль |
| --- | --- |
| `src/modules/service/authz/token.ts` | разбор/проверка HMAC-токена, claims |
| `src/modules/service/authz/scopes.ts` | tier-потолки, `requiredScope`, пересечение |
| `src/modules/service/authz/guard.ts` | решение allow/deny, привязка principal к запросу, аудит |
| `src/modules/service/server.ts` | вызов guard после bearer/tenant, старт-валидация секрета |
| `src/modules/service/state.ts` | `principalSecret` из env/деп-шва |
| `src/modules/service/api/tasks-job.ts` | principal/tier/scopes из проверенного токена |

## 10. Тесты и гейты

`tests/service/tenant-authz.test.ts`:

- валидный `write`-scope проходит на `POST /v1/sessions`;
- `free`-тенант получает `403` на write даже с `write` в scopes;
- битая подпись → `401`, просрочка → `401`, нет токена → `401`;
- `read`-scope не даёт write;
- чужой tenant в подписанном токене → `403 tenant-mismatch`, маршрут не исполняется;
- enforcement выключен → старый silo-путь работает без токена;
- ответы и аудит-события не содержат токена/секрета;
- `admin`-маршрут требует `admin`, `write` его не открывает.

Плюс целевые `tests/service`, `tests/arch/module-boundaries.test.ts`,
`tests/i18n.test.ts`, `tsc --noEmit`, Biome.

## 11. Что осталось

- RBAC-движок и маппинг групп → роли (enterprise auth волна 1).
- OIDC/JWKS/SCIM и проверка отзыва пользователя (волна 1).
- Подписанный policy-пакет с TTL (волна 2).
- Двухсекретная ротация и kill-switch версии токена.
- Квоты по tier и биллинг.
