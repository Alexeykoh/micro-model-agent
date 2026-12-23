# MMA Enterprise v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> План — рабочий артефакт, не нормативный контракт. Нормативное решение: `docs/specs/2026-12-19-mma-enterprise-design.md` (ветка `docs/enterprise-unified-spec`, коммит `be7c72c3`; перед исполнением влить в `dev`).

**Goal:** Реализовать нормативный контракт MMA Enterprise v1 (волны 0–2): per-user identity через OIDC, роли из групп IdP, подписанную политику с TTL/kill-switch, `actor` в аудите, thin/hybrid по workspace — поверх существующего фундамента, без форка ядра и без второго enforcement.

**Architecture:** Control plane — отдельный сервис (новый модуль `src/modules/control-plane/`, запуск `mma control-plane`). Runtime остаётся silo-процессом «1 тенант = 1 процесс»: расширяем существующие швы `src/modules/service/authz/*` (проверка identity), `build/policy*` (подпись/TTL/managed-слои), `service/runtime/task-*` (tenant/actor-аудит), `src/cli/commands.ts` (`mma login`). Новых точек enforcement не появляется: `ToolExecutor.execute()`, egress/DLP и authz-guard остаются единственными.

**Tech Stack:** Bun + TypeScript (strict, NodeNext), commander, `node:crypto` (Ed25519, JWKS/JWT verification), существующий `AgentServiceState`/`Host`/`SessionLogger`, `bun test`, Biome через `bun run quality`.

**База:** ветка плана создана от `dev` (`0a0c4f4b`). Спека лежит отдельной веткой `docs/enterprise-unified-spec`; до начала кода влить её в `dev` или работать в ветке, содержащей оба коммита.

---

## 0. Карта файлов

**Создать:**
- `src/modules/service/authz/oidc.ts` — проверка OIDC JWT: `iss`, `aud`, `exp`, `nbf`, `sub`, `groups`; JWKS-кэш и выбор ключа по `kid`; допустимый clock skew.
- `src/modules/service/authz/roles.ts` — группы → роли, RBAC-таблица возможностей, минимальный ABAC (`workspace`, `dataClass`, опц. `device.managed`).
- `src/modules/control-plane/types.ts` — DTO control plane v1 (`UserRecord`, `RoleAssignment`, `PolicyPackage`, `ScimUser`, `RevocationEntry`).
- `src/modules/control-plane/store.ts` — файловое хранилище v1 под `MMA_CONFIG_DIR/control-plane/` (атомарная запись; интерфейс готов под Postgres волны 5).
- `src/modules/control-plane/users.ts` — SCIM/webhook upsert по стабильному `objectGUID`/subject, dry-run diff, tombstone.
- `src/modules/control-plane/sign-policy.ts` — сборка и подпись policy package Ed25519 (`kid`, `version`, `execution`, `limits`, `managedLayers`).
- `src/modules/control-plane/server.ts` — HTTP control plane v1: `/v1/me`, `/v1/policy`, admin/SCIM-маршруты.
- `src/modules/build/policy-remote.ts` — доставка policy package с control plane на границе запуска/хода, TTL-деградация, аудит отказа.
- `src/cli/control-plane-command.ts` — `mma control-plane` (отдельный процесс).
- `src/cli/login-commands.ts` — `mma login --server <url>` (device flow: ссылка+код, опрос token endpoint).
- `src/cli/login-token-store.ts` — `TokenStore` (Windows Credential Manager / macOS Keychain / Linux secret service + in-memory fake).
- Тесты: `tests/service/oidc.test.ts`, `tests/service/roles.test.ts`, `tests/service/actor-audit.test.ts`, `tests/control-plane/*.test.ts`, `tests/build/policy-enterprise.test.ts`, `tests/build/policy-remote.test.ts`, `tests/cli/login-command.test.ts`, `tests/service/enterprise-v1.test.ts`.

**Изменить:**
- `src/modules/service/authz/token.ts`, `guard.ts`, `scopes.ts` — `Principal` получает `groups`/`roles`/`workspace`/`actor`; OIDC-проверка подключается при заданном issuer; legacy HMAC остаётся при выключенном identity.
- `src/modules/service/state.ts`, `src/config/types-service.ts`, `src/config/registry-service.ts`, `src/config/defaults.ts`, `src/i18n/{en,ru}.json` — новые ключи `service.identity.issuer`, `.audience`, `.jwksUrl`, `.clockSkewSec`, `.roleMap` (см. Task 3); defaults только в `defaults.ts`, иначе падает `tests/arch/default-single-source.test.ts`.
- `src/modules/service/runtime/task-registry.ts` (`TenantContext`), `src/modules/service/api/tasks-job.ts`, `src/modules/service/api/tasks-runner.ts`, `src/modules/service/runtime/task-audit.ts`, `src/modules/session/log-types.ts` — `actor` в контексте и в записях `service_task`.
- `src/modules/build/policy.ts`, `policy-load.ts`, `policy-runtime.ts` — key ring по `kid`, `revokedVersions` (kill-switch), `execution: thin|hybrid`, проверка отзыва, аудит решения.
- `src/cli/commands.ts` — регистрация `buildLoginCommands` и `buildControlPlaneCommand` (handler-map, без `if`-цепочек).
- `tests/service/tenant-authz.test.ts`, `tests/arch/session-provenance.test.ts`, `tests/build/policy.test.ts`, `tests/arch/build-composition.test.ts`, `tests/tools/managed-policy.test.ts` — расширить существующие гейты.

---

## Wave 0–1: Identity и аудит

### Task 1: OIDC JWT verifier + JWKS cache

**Files:**
- Create: `src/modules/service/authz/oidc.ts`
- Test: `tests/service/oidc.test.ts`

- [ ] **Step 1: Написать падающие тесты** на `verifyOidcToken` и `JwksCache`:
  - валидный JWT (Ed25519/RS256 через `generateKeyPairSync`) с `iss/aud/exp/sub/groups` → `ok: true`, `sub` и `groups` из claims;
  - `exp` в прошлом → `expired`; `nbf` в будущем больше `clockSkewSec` → `not_yet_valid`;
  - чужая `aud`, чужой `iss`, битая подпись, `alg: none`, неизвестный `kid` → отказ;
  - `sub` не берётся из заголовка/тела: при отсутствии `sub` → `invalid_claims`.
- [ ] **Step 2: Запустить и убедиться, что тесты падают:**
  `bun test tests/service/oidc.test.ts` → FAIL (module not found).
- [ ] **Step 3: Реализовать минимальный контракт:**
  ```ts
  export interface OidcIdentity {
    sub: string;
    issuer: string;
    groups: string[];
    expiresAt: number;
  }
  export type OidcFailure = "malformed" | "bad_signature" | "expired" | "not_yet_valid" | "invalid_claims" | "unknown_key";
  export type OidcResult = { ok: true; identity: OidcIdentity } | { ok: false; reason: OidcFailure };
  export function verifyOidcToken(input: {
    token: string; issuer: string; audience: string; jwks: JsonWebKeySet;
    nowMs?: number; clockSkewSec?: number;
  }): OidcResult;
  ```
  Разрешённые `alg`: только асимметричные из JWKS (`RS256`, `ES256`, `EdDSA`) — `none`/HS* отвергать. `JwksCache` с TTL и fail-closed при недоступности (не отдавать просроченный ключ как валидный сверх TTL).
- [ ] **Step 4: Прогнать тесты:** `bun test tests/service/oidc.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/service/authz/oidc.ts tests/service/oidc.test.ts && git commit -m "feat(service): verify OIDC access tokens via JWKS"`

### Task 2: Роли из групп IdP + минимальный ABAC

**Files:**
- Create: `src/modules/service/authz/roles.ts`
- Test: `tests/service/roles.test.ts`

- [ ] **Step 1: Написать падающие тесты:**
  - `resolveRoles(["MMA-Finance"], map)` → `["user"]`; две группы → две явные роли без авто-наследования;
  - неизвестная группа → пустой набор прав (deny by default), а не `user`;
  - `canAccess({role:"auditor"}, "read_audit")` true, `write_policy` false; `workspace_admin` ограничен своим `workspace`;
  - ABAC: `dataClass: "secret"` и `workspace: "other"` сужают доступ; `device.managed` учитывается только если атрибут передан.
- [ ] **Step 2: Запустить:** `bun test tests/service/roles.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  ```ts
  export const ENTERPRISE_ROLES = ["org_admin","security_admin","workspace_admin","builder","user","auditor","service","agent","guest"] as const;
  export type EnterpriseRole = (typeof ENTERPRISE_ROLES)[number];
  export interface RoleMapEntry { group: string; role: EnterpriseRole; workspace: string | null }
  export interface AbacContext { workspace: string; dataClass?: string; deviceManaged?: boolean }
  export function resolveRoles(groups: readonly string[], map: readonly RoleMapEntry[]): Array<{ role: EnterpriseRole; workspace: string | null }>;
  export function roleAllows(role: EnterpriseRole, capability: string, ctx: AbacContext & { targetWorkspace?: string }): boolean;
  ```
  Таблица RBAC — статическая в `roles.ts`; ABAC v1 — только `workspace`, `dataClass`, опц. `device.managed`.
- [ ] **Step 4:** `bun test tests/service/roles.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/service/authz/roles.ts tests/service/roles.test.ts && git commit -m "feat(service): map IdP groups to enterprise roles with ABAC narrowing"`

### Task 3: Подключить OIDC/роли к guard и конфигу service

**Files:**
- Modify: `src/modules/service/authz/token.ts`, `src/modules/service/authz/guard.ts`, `src/modules/service/state.ts`
- Modify: `src/config/types-service.ts`, `src/config/registry-service.ts`, `src/config/defaults.ts`, `src/i18n/en.json`, `src/i18n/ru.json`
- Test: `tests/service/tenant-authz.test.ts` (расширить)

- [ ] **Step 1: Добавить падающие тесты в `tests/service/tenant-authz.test.ts`:**
  - при заданном `issuer` запрос без/с просроченным Bearer → `401 problem+json`;
  - валидный OIDC-токен с группой роли `user` → `200` на read-маршруте; роль без права на write → `403`;
  - чужой `tenant`/workspace → `403 tenant-mismatch` до маршрута;
  - `sub` в `X-Mma-Principal` подделать нельзя: при OIDC-режиме заголовок игнорируется;
  - при пустом `issuer` legacy HMAC-principal и `service.token` работают как раньше (регрессия).
- [ ] **Step 2:** `bun test tests/service/tenant-authz.test.ts` → FAIL.
- [ ] **Step 3: Добавить ключи конфига** (`registry-service.ts` + `defaults.ts` + `types-service.ts` + i18n):
  - `service.identity.issuer` (string, `""`),
  - `service.identity.audience` (string, `""`),
  - `service.identity.jwksUrl` (string, `""`),
  - `service.identity.clockSkewSec` (int, `60`),
  - `service.identity.roleMap` (json, `[]`).
  `Principal` расширить опциональными `groups`, `roles`, `workspace`, `actor`; старые поля `tier`/`scopes` сохранить. В `authorizeRequest`: если `issuer` задан — взять `Authorization: Bearer` (кроме канала control-plane→runtime, где остаётся `service.token`), проверить `verifyOidcToken`, резолвить роли, проверить `roleAllows`, привязать `actor` к запросу; иначе — прежний путь.
- [ ] **Step 4:** `bun test tests/service/tenant-authz.test.ts tests/service/oidc.test.ts tests/service/roles.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/service/authz src/modules/service/state.ts src/config src/i18n tests/service/tenant-authz.test.ts && git commit -m "feat(service): enforce OIDC identity and role policy in authz guard"`

### Task 4: `actor` в tenant-контексте и `service_task` аудите

**Files:**
- Modify: `src/modules/service/runtime/task-registry.ts`, `src/modules/service/api/tasks-job.ts`, `src/modules/service/api/tasks-runner.ts`, `src/modules/service/runtime/task-audit.ts`, `src/modules/session/log-types.ts`
- Test: `tests/service/actor-audit.test.ts` (новый), `tests/arch/session-provenance.test.ts` (расширить)

- [ ] **Step 1: Написать падающий тест:** запустить tenant-задачу с проверенным principal → в `session.jsonl` обе записи `service_task` (старт и терминальная) содержат
  `actor: { sub, groups, role, workspace }`; без `actor` (при включённом identity) tenant-маршрут не стартует; health/ready/openapi/docs остаются доступны без `actor`.
- [ ] **Step 2:** `bun test tests/service/actor-audit.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - `TenantContext` дополнить `actor?: ServiceActor`;
  - `tenantOf()` в `tasks-job.ts` заполняет `actor` из `requestPrincipal(req)` (не из заголовков/тела);
  - `tasks-runner.ts` и `task-audit.ts` пишут `actor` в стартовую/терминальную запись `service_task` (без токена/подписи);
  - в `SessionLogEntry` (`log-types.ts`) добавить аддитивное поле `actor?: ServiceActor`; replay/схемы tolerate.
- [ ] **Step 4:** `bun test tests/service/actor-audit.test.ts tests/arch/session-provenance.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/service src/modules/session/log-types.ts tests/service/actor-audit.test.ts tests/arch/session-provenance.test.ts && git commit -m "feat(service): record verified actor in tenant task audit"`

---

## Wave 1–2: Control plane и подписанная политика

### Task 5: Control plane v1: store, роли и `/v1/me`

**Files:**
- Create: `src/modules/control-plane/types.ts`, `store.ts`, `roles.ts` (или переиспользовать `service/authz/roles.ts`), `server.ts`
- Create: `src/cli/control-plane-command.ts`
- Modify: `src/cli/commands.ts`
- Test: `tests/control-plane/server.test.ts`

- [ ] **Step 1: Написать падающие тесты сервера** (чистый HTTP на ephemeral port, temp `MMA_CONFIG_DIR`):
  - `GET /v1/me` с валидным OIDC Bearer → `{ sub, workspace, role, groups }`;
  - без токена/с просроченным → `401`; чужой workspace → `403`;
  - `GET /health` без auth → `200`;
  - `POST /admin/roles` (роль `org_admin`) создаёт запись `группа → роль → workspace`; `user` получает `403`;
  - store атомарно переживает рестарт процесса.
- [ ] **Step 2:** `bun test tests/control-plane/server.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - `store.ts`: `ControlPlaneStore` с атомарной записью (temp+rename) в `join(configDir, "control-plane", "state.json")`; методы users/roles/revocations/policy;
  - `server.ts`: HTTP-роутер с таблицей маршрутов (не цепочка `if`), OIDC-проверка через `verifyOidcToken`, problem+json ошибки; `/v1/me` и `/health`;
  - `control-plane-command.ts`: `mma control-plane --port <n> --config-dir <dir>`; `buildControlPlaneCommand(program)`; регистрация в `commands.ts` рядом с `buildBuildCommands`.
- [ ] **Step 4:** `bun test tests/control-plane/server.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/control-plane src/cli/control-plane-command.ts src/cli/commands.ts tests/control-plane/server.test.ts && git commit -m "feat(control-plane): add v1 server with store, roles and /v1/me"`

### Task 6: SCIM/webhook пользователи: upsert, dry-run, tombstone

**Files:**
- Create: `src/modules/control-plane/users.ts`
- Test: `tests/control-plane/users.test.ts`

- [ ] **Step 1: Написать падающие тесты:**
  - `syncUsers(existing, incoming, { dryRun: true })` возвращает diff `{create, update, disable}` и ничего не меняет;
  - повторный sync по тому же `subject`/`objectGUID` обновляет запись, не создаёт дубль; смена email не ломает ключ;
  - удалённый/disabled пользователь → `tombstone` (сессии/токены отозваны, запись остаётся), а не hard delete;
  - конфликт/отсутствующий стабильный id → в отчёт, не в тихое слияние.
- [ ] **Step 2:** `bun test tests/control-plane/users.test.ts` → FAIL.
- [ ] **Step 3: Реализовать экспорт:** `applyUserSync(store, incoming, opts)` + `isUserDisabled(store, sub)`; добавить маршрут `POST /admin/scim/sync?dryRun=1` и `POST /webhooks/idp` в `server.ts` (за auth/admin, без секретов в логах).
- [ ] **Step 4:** `bun test tests/control-plane/users.test.ts tests/control-plane/server.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/control-plane tests/control-plane && git commit -m "feat(control-plane): SCIM upsert with dry-run and tombstones"`

### Task 7: Подпись policy package: `kid`, key ring, kill-switch

**Files:**
- Create: `src/modules/control-plane/sign-policy.ts`
- Modify: `src/modules/build/policy.ts`
- Test: `tests/control-plane/sign-policy.test.ts`, `tests/build/policy-enterprise.test.ts`

- [ ] **Step 1: Написать падающие тесты:**
  - `signPolicyPackage(payload, privateKeyPem, kid)` → пакет с `signature` и `kid`, проходит `verifyPolicyPackage` с key ring `{ [kid]: publicKeyPem }`;
  - пакет с неизвестным `kid`, подменённой подписью, просроченным TTL отклоняется (`unknown_key`/`bad-signature`/`expired`);
  - `revokedVersions`/`revokedTools` (kill-switch) → пакет не применяется как enforce, состояние `read-only`, причина `revoked`;
  - ротация: два активных ключа принимаются одновременно; после удаления старого — старый `kid` отвергается;
  - `execution: "thin" | "hybrid"` парсится и попадает в `ManagedPolicyState`; отсутствие → `hybrid`.
- [ ] **Step 2:** `bun test tests/control-plane/sign-policy.test.ts tests/build/policy-enterprise.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - в `build/policy.ts` расширить `verifyPolicyPackage` входом `publicKeysPem: Record<string,string>` (совместимый fallback на одиночный `publicKeyPem` сохранить), `revoked?: string[]` (версии/инструменты), полями `execution`, `kid`; новый reason `revoked`/`unknown_key`;
  - в `policy-load.ts` читать key ring из `MMA_POLICY_PUBLIC_KEYS` (JSON `{kid: pem}`; секрет только env/KMS), отдельно `MMA_POLICY_REVOKED_VERSIONS`;
  - `sign-policy.ts` подписывает канонический payload через `canonicalJson` из `build/revision.ts` (та же функция, что проверяет верификатор).
- [ ] **Step 4:** `bun test tests/control-plane/sign-policy.test.ts tests/build/policy-enterprise.test.ts tests/build/policy.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/build src/modules/control-plane/sign-policy.ts tests && git commit -m "feat(policy): kid key ring, kill-switch and execution mode"`

### Task 8: Доставка политики с control plane + TTL-деградация

**Files:**
- Create: `src/modules/build/policy-remote.ts`
- Modify: `src/modules/build/policy-load.ts`, `src/modules/build/policy-runtime.ts`, `src/modules/control-plane/server.ts`
- Test: `tests/build/policy-remote.test.ts`, `tests/control-plane/server.test.ts`

- [ ] **Step 1: Написать падающие тесты:**
  - `fetchAndApplyPolicy({ serverUrl, token, fetchImpl, now })` получает `/v1/policy`, проверяет подпись/TTL и ставит `enforce` с `workspace`, `execution`, `toolsDeny`, `modelsAllow`, `dlpMode`, `limits`;
  - недоступный control plane до TTL → остаётся последний валидный пакет (`enforce`); после TTL → `read-only` с причиной; fetch-ошибка не даёт fail-open;
  - подмена/просрочка при приходе нового пакета → `read-only` + событие аудита с причиной, без значений пакета;
  - `revokedVersions` проверяется при каждом обновлении/на границе хода; пакет не применяется посреди хода.
- [ ] **Step 2:** `bun test tests/build/policy-remote.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - `policy-remote.ts`: `fetchPolicyPackage`, `applyFetchedPolicy`, `PolicyFetchFailure = "unreachable" | "unauthorized" | "invalid-package" | "bad-signature" | "expired" | "revoked" | "unknown-key"`; состояние `{lastValid, appliedAt, ttlSec}` в модуле;
  - `control-plane/server.ts`: `GET /v1/policy` за auth возвращает подписанный пакет workspace (контент из store/роль-политики), без секретов;
  - boot/host-shim: в `policy-load.ts` поддержать `policy.provider: signed-remote` с URL в `ref` (`https://...`) через `policy-remote`; в `policy-runtime.ts` добавить `reset`/тестовые хуки.
- [ ] **Step 4:** `bun test tests/build/policy-remote.test.ts tests/control-plane/server.test.ts tests/build/policy.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/build src/modules/control-plane/server.ts tests && git commit -m "feat(policy): fetch signed policy from control plane with TTL fallback"`

### Task 9: Thin/hybrid enforcement и запрет локального ослабления

**Files:**
- Modify: `src/modules/build/policy-runtime.ts`, `src/cli/main.ts` (или точка выбора LocalHost/RemoteHost), `src/modules/daemon/protocol.ts` (если нужен признак режима)
- Test: `tests/tools/managed-policy.test.ts` (расширить), `tests/build/thin-hybrid.test.ts` (новый)

- [ ] **Step 1: Написать падающие тесты:**
  - `execution: "thin"` + локальный запуск без `--daemon` → явная ошибка «workspace требует thin/сервер», локальные тулы не исполняются;
  - `execution: "hybrid"` → тулы локально работают, но `--allow-tool`/`--no-dlp` не ослабляют `toolsDeny`/`toolsAllow`/`dlpMode`;
  - `--no-dlp`/`--model`/`--allow-tool` при управляемой политике → отклонение/игнор с записью причины (проверить существующие managed-тесты и добавить thin).
- [ ] **Step 2:** `bun test tests/build/thin-hybrid.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - в `policy-runtime.ts` экспортировать `managedExecutionMode(): "thin"|"hybrid"`; `assertLocalExecutionAllowed()` бросает `thin-required` при `thin`;
  - в точке выбора локального запуска (`main.ts` / LocalHost bootstrap) проверить режим до создания агента; при `thin` направить на RemoteHost/ошибку с понятным hint;
  - `host.allowLocal`: локальный режим запрещён при managed-политике workspace (policy приходит с сервера), флаги не обходят.
- [ ] **Step 4:** `bun test tests/build/thin-hybrid.test.ts tests/tools/managed-policy.test.ts tests/arch/build-composition.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/modules/build src/cli src/modules/daemon tests && git commit -m "feat(policy): enforce thin/hybrid workspace execution mode"`

---

## Wave 1: CLI login и финальная проверка

### Task 10: `mma login` (device flow) + системное хранилище токена

**Files:**
- Create: `src/cli/login-commands.ts`, `src/cli/login-token-store.ts`
- Modify: `src/cli/commands.ts`, `src/i18n/en.json`, `src/i18n/ru.json`
- Test: `tests/cli/login-command.test.ts`

- [ ] **Step 1: Написать падающие тесты:**
  - `runDeviceLogin({ serverUrl, fetchImpl, sleep, prompt })`: получает device code/URL, показывает ссылку+код, опрашивает token endpoint до `access_token`, сохраняет токен через `TokenStore`;
  - `TokenStore` fake в памяти: `set/get/delete`; сервер получает `Authorization: Bearer <token>`;
  - ошибки `authorization_pending` (продолжать), `slow_down` (увеличить интервал), `access_denied`/`expired` (понятная ошибка, без утечки токена в лог).
- [ ] **Step 2:** `bun test tests/cli/login-command.test.ts` → FAIL.
- [ ] **Step 3: Реализовать:**
  - `login-token-store.ts`: интерфейс `TokenStore`, фабрика `createSystemTokenStore()` — Windows Credential Manager (`cmdkey`), macOS Keychain (`security`), Linux secret service (`secret-tool`); fallback-ошибка, а не запись токена в `.mmrc`/ENV;
  - `login-commands.ts`: `buildLoginCommands(program)` → `mma login --server <url>` (handler-map); i18n-ключи `cli.login.*` в оба словаря симметрично;
  - зарегистрировать в `commands.ts` (рядом с `buildBuildCommands`, ленивый import).
- [ ] **Step 4:** `bun test tests/cli/login-command.test.ts` → PASS.
- [ ] **Step 5: Commit:** `git add src/cli tests/cli/login-command.test.ts src/i18n && git commit -m "feat(cli): add mma login device flow with OS token store"`

### Task 11: End-to-end v1 smoke: fake IdP + control plane + runtime

**Files:**
- Test: `tests/service/enterprise-v1.test.ts` (новый)
- Modify (при необходимости): `tests/service/harness.ts` / `tests/service/contract-helpers.ts`

- [ ] **Step 1: Написать интеграционный тест** (ephemeral ports, temp `MMA_CONFIG_DIR`, fake JWKS/IdP, реальный `startControlPlane` + `startAgentService`):
  - OIDC-токен пользователя `user@corp` с группой `MMA-Finance` → `/v1/tasks` принимает, в `session.jsonl` есть `actor` с ролью `user` и workspace `Finance`;
  - увольнение (tombstone в control plane) → следующий запрос `401/403`, не «работа по старым правилам»;
  - подменённый policy package → `read-only`/отказ + событие аудита; локальный флаг не ослабляет;
  - чужой workspace/tenant → `403 tenant-mismatch`;
  - health/ready/openapi/docs доступны без `actor`.
- [ ] **Step 2:** `bun test tests/service/enterprise-v1.test.ts` → FAIL (пока нет связки) / затем PASS после Task 1–10.
- [ ] **Step 3: Commit:** `git add tests/service/enterprise-v1.test.ts && git commit -m "test(service): end-to-end enterprise v1 identity, policy and actor audit"`

### Task 12: Гейты, качество, живой пилот

**Files:**
- Modify: `docs/agents/gates.md` (только если добавляется новый гейт), `docs/specs/2026-12-19-mma-enterprise-design.md` §9 (статус/ссылки) — по факту реализации
- Run: целевые тесты + `bun run quality`

- [ ] **Step 1: Прогнать целевые тесты волны:**
  ```bash
  bun test tests/service/oidc.test.ts tests/service/roles.test.ts tests/service/tenant-authz.test.ts tests/service/actor-audit.test.ts tests/control-plane tests/build/policy-enterprise.test.ts tests/build/policy-remote.test.ts tests/build/thin-hybrid.test.ts tests/tools/managed-policy.test.ts tests/arch/build-composition.test.ts tests/arch/config-effects.test.ts tests/arch/session-provenance.test.ts tests/cli/login-command.test.ts tests/service/enterprise-v1.test.ts
  ```
  Expected: PASS, 0 fail.
- [ ] **Step 2: `bun run quality`** → PASS (typecheck, frontend, arch-гейты, lint, fallow).
- [ ] **Step 3: Живой пилот волны 0** (по правилам AGENTS.md: фоном с логом/PID, короткий readiness-поллинг, остановка по PID): поднять fake/локальный IdP + `mma control-plane`, выполнить `mma login`, один запрос `/v1/tasks`, отозвать пользователя (tombstone), убедиться в `401/403` и записи `actor` в `session.jsonl`. Приложить доказательство (лог/команда) в задачу PFT.
- [ ] **Step 4: Обновить спеку** (статус v1, фактические имена конфиг-ключей/маршрутов) и `docs/agents/service-api.md` только в части публичных контрактов; при изменении поведения — тест, падающий без правки.
- [ ] **Step 5: Commit:** `git add docs tests src && git commit -m "docs(enterprise): record v1 contract implementation and gates"` (или отдельные коммиты по файлам).

---

## Порядок и параллелизм

- **Параллельно:** Task 1, Task 2, Task 5 (store/типы сервера без policy), Task 10 (CLI login на fake token endpoint).
- **После Task 1–2:** Task 3 → Task 4 → Task 11.
- **После Task 5:** Task 6, Task 7 (подпись можно параллельно с Task 6), затем Task 8 → Task 9 → Task 11.
- **Task 12** последний, после зелёных Task 1–11.
- Каждая задача — отдельная ветка от `dev` (или логическая группа в одной ветке волны), зелёные целевые тесты и `bun run quality`, коммит по конвенции. Полный `bun test` — только на деплое/релизе.

## Self-review плана

- **Покрытие спеки:** INV-E-1 (нет форка — все правки в существующих швах), INV-E-2/9/10 (Task 3/9/7 + managed-гейты), INV-E-3/4 (Task 1–3, 6), INV-E-5/7 (Task 7–8), INV-E-6 (Task 4, 11), INV-E-8 (Task 3/11), INV-E-11 (Task 4/7/8, тесты без секретов), волны 0–2 покрыты Task 1–12; волны 3–5 явно вне плана.
- **Типы/имена:** единые `OidcIdentity`, `EnterpriseRole`, `ServiceActor`, `PolicyFailureReason` расширяется `revoked`/`unknown_key`; `Principal` расширяется опциональными полями; конфиг-ключи `service.identity.*` согласованы между Task 3 и 11.
- **Риски:** JWKS/control plane недоступность — fail-closed через `policy-remote`; ключ подписи только в env/KMS; токен не пишется в файл/лог; tenant/principal только из auth; новые key defaults только в `src/config/defaults.ts`.
