# DLP Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Поднять полноту и качество DLP до ≥8/10: field-aware и секреты в структурированных данных, response-side редактирование, кастомные правила/словари, policy actions (audit/block/redact и пороги), закрытие каналов MCP/bash/symlink, единый canary-корпус и документация.

**Architecture:** Все новые детекторы подключаются в `classify`/`projectText`/`projectDeep`; field-aware — отдельный модуль, который переиспользуется в глубокой проекции и текстовом детекторе. Действия политики (`allow|audit|redact|block`) вычисляются в одном месте по классу и цели. Response-side идёт через `SanitizingProvider` и hold-back-буфер, используя тот же `classify`/маски. Конфиг расширяется ключами `security.dataPolicy.*` с валидацией и эффектом `provider.rebuild`.

**Tech Stack:** TypeScript (Bun, strict), vitest-совместимый `bun test`, Registry config (`src/config/registry-data-policy.ts`), i18n `src/i18n/{en,ru}.json`, статическая документация `gh-pages/docs.html` и `docs/mma-features-overview.md`.

**Спека:** [2026-12-16-dlp-hardening-design.md](../../specs/2026-12-16-dlp-hardening-design.md).

---

## File Structure

Создать:
- `src/modules/security/data-policy/field-rules.ts` — встроенный словарь полей, нормализация имён, matching `sensitiveFields`/`secretFields`, `fieldClassFor(key, config)`.
- `src/modules/security/data-policy/detectors/fields.ts` — текстовый детектор присваиваний/JSON-пар по именам полей.
- `src/modules/security/data-policy/detectors/custom.ts` — компиляция/прогон `customRules`.
- `src/modules/security/data-policy/detectors/terms.ts` — exact-match детектор `sensitiveTerms`.
- `src/modules/security/data-policy/policy-actions.ts` — `actionForClass`, `thresholdFor`, `blockedFinding`, валидаторы конфига.
- `src/modules/security/data-policy/response.ts` — `projectResponseText` (только response-классы/термины/скрытые пути), `StreamingRedactor`.
- `src/modules/security/data-policy/errors.ts` — `EgressBlockedError` (чтобы `project.ts` мог бросать без цикла с `guard.ts`).
- `src/modules/providers/sanitizing-output.ts` — обёртка стрима с hold-back буфером.
- `tests/security/dlp-field-aware.test.ts`, `dlp-custom-rules.test.ts`, `dlp-policy-actions.test.ts`, `dlp-response-scan.test.ts`, `dlp-canary-corpus.test.ts`, `helpers/dlp-corpus.ts`.

Изменить:
- `src/modules/security/data-policy/types.ts` — новые поля конфига, `audit` outcome, `audit` флаг summary, `filterOutput?.`.
- `src/modules/security/data-policy/defaults.ts` — дефолты новых полей.
- `src/config/registry-data-policy.ts` — регистрация 9 новых ключей + валидаторы.
- `src/config/security.ts` — deep-merge новых полей (если нужно).
- `src/modules/security/data-policy/classify.ts` — подключить `custom`/`terms`/`fields` (с опциональным config).
- `src/modules/security/data-policy/project.ts` — field-aware в `projectDeep`, действия `allow/audit/redact/block`, пороги, аудит-хиты; вынести маску/проекцию при необходимости, чтобы не превысить 300 строк.
- `src/modules/security/data-policy/guard.ts` — catch/re-export `EgressBlockedError`, диагностика `audited`, вызов `projectResponseText` для `filterOutput`.
- `src/modules/security/data-policy/project-tools.ts` — не пропускать тул-идентификаторы через field-aware (уже отдельный путь; проверить тестом).
- `src/modules/security/data-policy/turn-journal.ts` — учитывать `audited`, флаг `audit`.
- `src/core/bootstrap/egress-sink.ts` — `dlp_audit` в audit.jsonl/security events.
- `src/core/context/message-bookkeeping.ts` — при необходимости пометить response? (нет, E1-фильтр до попадания в контекст).
- `src/modules/providers/sanitizing.ts` — `filterOutput` на text/reasoning/tool_call; `ProviderEgressGuard` опциональный метод; потоковый буфер.
- `src/tools/file-content-tag.ts` — рекурсивные MCP-аргументы, bash `$(...)`/backticks.
- `src/modules/mcp/module.ts` — проверить, что MCP args проходят через outbound и тегируются; при необходимости прокид `mcpCall` generic args.
- `src/modules/webui/assets/js/settings/controls.ts` — новая секция DLP-правил (json/list ключи).
- `src/i18n/en.json`, `src/i18n/ru.json` — key/desc для новых ключей и секций.
- `tests/config/data-policy-effects.test.ts` — заменить магическое `16` на проверку полноты по дефолтам/списку.
- `tests/security/path-policy.test.ts`, `tests/tools/file-content-tag-shell.test.ts`, `tests/tools/file-content-egress.test.ts`, `tests/security/outbound-projection.test.ts`, `tests/providers/sanitizing-provider.test.ts` — новые и исправленные сценарии.
- `docs/specs/README.md` — ссылка на новую спеку.
- `docs/mma-features-overview.md`, `gh-pages/docs.html` — описание новых возможностей.

---

## Task 1: Конфиг, типы, дефолты, валидация

**Files:**
- Modify: `src/modules/security/data-policy/types.ts`, `defaults.ts`, `src/config/registry-data-policy.ts`, `src/config/security.ts`.
- Test: `tests/config/data-policy-effects.test.ts`, `tests/config/data-policy-config.test.ts`.

- [ ] **Step 1: Написать падающий тест валидации/дефолтов**

```ts
// tests/config/data-policy-config.test.ts
import { describe, expect, it } from "vitest";
import { DATA_POLICY_DEFS } from "../../src/config/registry-data-policy";
import { parseConfigValue } from "../../src/config/registry-parse";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";

describe("security.dataPolicy new keys", () => {
  it("has safe defaults", () => {
    expect(DEFAULT_DATA_POLICY.mode).toBe("enforce");
    expect(DEFAULT_DATA_POLICY.classActions).toEqual({});
    expect(DEFAULT_DATA_POLICY.confidenceOverrides).toEqual({});
    expect(DEFAULT_DATA_POLICY.sensitiveFields).toEqual([]);
    expect(DEFAULT_DATA_POLICY.secretFields).toEqual([]);
    expect(DEFAULT_DATA_POLICY.sensitiveTerms).toEqual([]);
    expect(DEFAULT_DATA_POLICY.customRules).toEqual([]);
    expect(DEFAULT_DATA_POLICY.responseScan).toBe(true);
    expect(DEFAULT_DATA_POLICY.responseClasses).toEqual(["secret"]);
  });

  it("rejects unknown class action / bad regex", () => {
    const def = DATA_POLICY_DEFS.find((d) => d.key === "security.dataPolicy.classActions")!;
    const bad = parseConfigValue(def, JSON.stringify({ nope: "block" }));
    expect(bad.ok).toBe(false);
    const rules = DATA_POLICY_DEFS.find((d) => d.key === "security.dataPolicy.customRules")!;
    expect(parseConfigValue(rules, JSON.stringify([{ name: "x", pattern: "(" }])).ok).toBe(false);
  });
});
```

- [ ] **Step 2: Прогнать тест — убедиться, что падает**

Run: `bun test tests/config/data-policy-config.test.ts`
Expected: FAIL — ключей/полей ещё нет.

- [ ] **Step 3: Расширить контракт `DataPolicyConfig`**

В `types.ts`:
```ts
export type PolicyAction = "allow" | "audit" | "redact" | "block";
export interface CustomRule {
  name: string;
  pattern: string;
  flags?: string;
  dataClass?: DataClass;
  confidence?: number;
}
export interface DataPolicyConfig {
  // ...
  mode: "enforce" | "audit";
  classActions: Partial<Record<DataClass, PolicyAction>>;
  confidenceOverrides: Partial<Record<DataClass, number>>;
  sensitiveFields: string[];
  secretFields: string[];
  sensitiveTerms: string[];
  customRules: CustomRule[];
  responseScan: boolean;
  responseClasses: DataClass[];
}
```
`GuardDiagnostic.outcome` расширить `"audited"`, `EgressTurnSummary` — `audit?: boolean`.

- [ ] **Step 4: Дефолты и валидаторы**

`defaults.ts` — добавить поля в `DEFAULT_DATA_POLICY` по таблице спеки.
`registry-data-policy.ts` — использовать helper `dpJson` с `effects: REBUILD`, `extraValidate` через `parseConfigValue`/валидаторы из `policy-actions.ts`; list-ключи через `dpList`; `mode` — enum. Валидации:
- `classActions`: объект, ключи `DataClass`, значения `PolicyAction`.
- `confidenceOverrides`: объект, значения 0.05–0.9.
- `customRules`: массив ≤64, поля/флаги/компиляция regex.
- `responseClasses`: только DataClass.
`security.ts` merge оставить spread (новые поля подтянутся), при желании вложенные объекты тоже spread.

- [ ] **Step 5: Обновить gate и прогнать**

`tests/config/data-policy-effects.test.ts`: заменить `toHaveLength(16)` на проверку, что каждый ключ из `DATA_POLICY_DEFS` есть и эффект rebuild (или список из 25 ключей), без хрупкого магического числа.
Run: `bun test tests/config/data-policy-config.test.ts tests/config/data-policy-effects.test.ts`
Expected: PASS.
Commit: `feat(dlp): add field-aware, custom rules, actions and response config keys`.

---

## Task 2: Field-aware DLP

**Files:**
- Create: `src/modules/security/data-policy/field-rules.ts`, `detectors/fields.ts`.
- Modify: `classify.ts`, `project.ts`.
- Test: `tests/security/dlp-field-aware.test.ts`.

- [ ] **Step 1: Написать падающие тесты**

```ts
// tests/security/dlp-field-aware.test.ts
import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";

const ctx = { baseDir: "C:\\work", home: "C:\\Users\\alex", hostname: "PC", username: "alex", env: {} };
const external = (config = DEFAULT_DATA_POLICY) => createGuard({ config, target: { kind: "provider", trusted: false, host: "api.openai.com" }, ctx });
const local = (config = DEFAULT_DATA_POLICY) => createGuard({ config, target: { kind: "provider", trusted: true, host: "localhost" }, ctx });

it("masks secret/PII values by field name in objects", () => {
  const g = external();
  const out = g.sanitizeChat([{ role: "user", content: "see" }, { role: "tool", content: "", name: "x" }]);
  const obj = { password: "hunter2", userName: "alice", phones: ["+7 (912) 345-67-89"], items: [{ fullName: "Иван Иванов" }] };
  const r = g.filterClient(obj);
  expect(r).toEqual({ password: "[SECRET]", userName: "[PII]", phones: ["[PII]"], items: [{ fullName: "[PII]" }] });
  // keys intact
  expect(Object.keys(r)).toEqual(["password", "userName", "phones", "items"]);
});

it("local trusted sees PII field values but not secret fields", () => {
  const r = local().filterClient({ userName: "alice", password: "hunter2" });
  expect(r.userName).toBe("alice");
  expect(r.password).toBe("[SECRET]");
});
```
Плюс тесты: кастомные `sensitiveFields`/`secretFields` с glob; JSON-текст `{"password":"Secret12345"}` и `{"userName":"alice"}`; `password === confirmPassword` не маскируется; имя ключа `name` не маскируется; `tool defs name` не маскируется.

- [ ] **Step 2: Реализовать `field-rules.ts`**

Экспорт:
```ts
export function normalizeFieldName(name: string): string; // lower, strip [] quotes, split dots take last
export function fieldClassFor(key: string, config: DataPolicyConfig, path?: string): "secret" | "pii" | undefined;
```
Встроенные множества `SECRET_FIELD_NAMES`, `PII_FIELD_NAMES`; glob matching `*`/`?` через простой `matchField`; пользовательские списки имеют приоритет над встроенными (secret > pii). Для `path` (dotted) матчить и полное, и последнее имя.

- [ ] **Step 3: Реализовать `detectors/fields.ts`**

Текстовый детектор:
- JSON-пары: `/(["'])([A-Za-z_][\w.-]*)\1\s*:\s*(["'])([^"'\n]{1,200})\3/g` — если `fieldClassFor` даёт класс, value span маскируется (secret: `redact: true` conf 1; pii conf 0.9). Не трогать значение, если оно уже маска (`^\[[A-Z]+\]$`) или пустое.
- Присваивания: `/(?<![\w$])([A-Za-z_][\w$]*)\s*(=|:)\s*(["'])([^"'\n]{1,200})\3/g` для полей (исключая `==`, `===`, `=>`; regex lookahead). Для secret fields применять `looksSecret`-подобную проверку (digit+letter или known prefix); для PII полей — только если значение похоже на значение (не `string`, `number`, `undefined`, `true`/`false`, `null`, placeholder); для `userName`/`login` длина >=2.
- Вернуть Finding с `kind: "field:<normalized>"` или `"secret:field"`.

- [ ] **Step 4: Встроить в `classify`/`projectText`/`projectDeep`**

- `classify(text, ctx)` без config: подключить `detectFieldText(text, DEFAULT_DATA_POLICY)` (встроенные поля) — тогда классификация JSON-секретов работает и в тестах напрямую.
- В `projectText` после `classify`: добавить `detectFieldText(text, config)` (или передать config в `classify(text, ctx, config)`); объединить и `dedupe`.
- В `projectDeep`: при обходе объекта вычислять `fieldClass` для ключа; передавать `fieldHint` в рекурсию. Для строкового значения под `fieldHint`:
  - если значение уже маска/пустое — не трогать;
  - если класс `secret` — создать Finding на весь строковый диапазон (`start=0,end=value.length`, kind `secret:field`, confidence 1) и отредактировать; PII — kind `field:<name>` confidence 0.9;
  - иначе обычный `projectText`.
  - при `fieldHint` не применять текстовый field-детектор повторно к тому же значению (избежать двойного счёта) — либо дедуп по диапазону.
- Массивы под fieldHint наследуют hint для строковых элементов; вложенные объекты — вычисляют свои ключи (но если родитель fieldHint secret/pii? вложенный объект под `credentials` — маскировать все строковые листья; продумать: если `fieldHint` задан и встречается объект/массив — сохранять hint до примитивов).
- Убедиться, что `project-tools` не затронут (он не зовёт projectDeep).

- [ ] **Step 5: Тесты и commit**

Run: `bun test tests/security/dlp-field-aware.test.ts tests/security/data-policy.test.ts tests/security/data-policy-secrets.test.ts tests/security/dlp-tool-name.test.ts`
Expected: PASS.
Commit: `feat(dlp): classify values by field names and structured JSON secrets`.

---

## Task 3: Custom rules + terms (EDM-lite)

**Files:**
- Create: `detectors/custom.ts`, `detectors/terms.ts`.
- Modify: `classify.ts`, `project.ts` (передавать config в classify).
- Test: `tests/security/dlp-custom-rules.test.ts`.

- [ ] **Step 1: Тесты**
  - `customRules: [{ name: "employee-id", pattern: "EMP-\\d{6}", dataClass: "pii", confidence: 0.95 }]` маскирует `EMP-123456` только при confidence ≥ порога; невалидный regex не роняет classify.
  - `sensitiveTerms: ["Иванов Иван", "ACME-42"]` маскирует точные вхождения (case-insensitive, кириллица), не маскирует подстроку внутри слова; короткие/пустые игнорируются.
  - правила работают в `sanitizeChat` и `filterClient`.

- [ ] **Step 2: Реализация**
  - `custom.ts`: `detectCustomRules(text, rules)` — лимит текста 100k, компиляция `new RegExp(pattern, flags)` в try/catch, `g` добавляется если нет; не маскировать zero-length; `kind: "custom:<name>"`, `dataClass` из правила (default pii), `confidence` 0.85 по умолчанию, `redact: true`. Кэш скомпилированных по строке правила (Map, можно без кэша).
  - `terms.ts`: `detectTerms(text, terms)` — escape regex, Unicode-границы `(?<![\p{L}\p{N}_])...(?![\p{L}\p{N}_])`, flags `giu`, kind `"term"`, confidence 0.95, `pii`.
  - `classify.ts`: расширить сигнатуру `classify(text, ctx, config: DataPolicyConfig = DEFAULT_DATA_POLICY)`; добавить поля/термины/custom. Убедиться, что вызовы без config работают.
  - `project.ts`: передавать `config` в `classify`.

- [ ] **Step 3: Прогон и commit**

Run: `bun test tests/security/dlp-custom-rules.test.ts tests/security/dlp-field-aware.test.ts tests/security/data-policy.test.ts`
Commit: `feat(dlp): add custom regex rules and exact-match terms`.

---

## Task 4: Policy actions (allow/audit/redact/block), thresholds, audit outcome

**Files:**
- Create: `policy-actions.ts`, `errors.ts`.
- Modify: `project.ts`, `guard.ts`, `turn-journal.ts`, `types.ts`, `egress-sink.ts`.
- Test: `tests/security/dlp-policy-actions.test.ts`.

- [ ] **Step 1: Тесты**
  - `mode: "audit"` — payload не меняется, `changed=false`, guard диагностирует `outcome: "audited"` со stats/hits; turn journal получает summary с `audit: true`.
  - `classActions: { secret: "block" }` — `sanitizeChat` бросает `EgressBlockedError`, внутренний провайдер не вызывается (в `SanitizingProvider` тесте).
  - `classActions: { pii: "allow" }` — PII не маскируется на внешнем, секреты по-прежнему маскируются.
  - `classActions: { path: "audit" }` — пути не меняются, но диагностика `audited` содержит path stats.
  - `confidenceOverrides: { pii: 0.9 }` — СНИЛС/паспорт с confidence ниже порога пропускаются; `confidenceOverrides: { pii: 0.3 }` — пропускает.
  - `filterClient` с block классом бросает `EgressBlockedError`.

- [ ] **Step 2: `policy-actions.ts`**
```ts
export function thresholdFor(config: DataPolicyConfig, cls: DataClass): number;
export function actionForClass(config: DataPolicyConfig, cls: DataClass, target: EgressTarget): PolicyAction;
export function validateClassActions(v: unknown): boolean; // и др. валидаторы для registry
```
`actionForClass`: если класс не включён `enabledClasses` — `"allow"`; иначе `classActions[cls] ?? "redact"`; при `config.mode === "audit"` вернуть `"audit"`, кроме случая когда класс не включён. Для `classActions[cls] = "allow"` — allow даже если egress true. Неизвестные значения → redact.
`errors.ts`: `EgressBlockedError` (как в guard сейчас). `guard.ts` импортирует/реэкспортирует его.

- [ ] **Step 3: `project.ts`**
  - Фильтр findings: `enabledClasses` + `thresholdFor`; class action:
    - `block` — бросить `EgressBlockedError("policy block: <class>")` (без значения/kind? kind можно, без значения);
    - `audit` — учесть stats/tokens/redactions (would-be label), но не менять текст и не двигать cursor; hits/replacements как у redact;
    - `allow` — не попадает в findings вообще (или отфильтровать).
  - `changed` — только если реально были redact-находки; `audited` флаг вернуть в `TextProjection`/`Projected`? Guard должен знать был ли аудит. Добавить `audited: boolean` в `TextProjection` и `Projected`; `projectDeep` агрегирует.
  - Для audit-режима `projectText` возвращает `text` исходный, но stats/tokens/redactions заполнены и `audited: true`, `changed: false`.
  - В `projectDeep` аккумулировать `audited`.
  - Не забыть `projectDeep` field-aware (Task 2).
- [ ] **Step 4: `guard.ts`**
  - При ошибке `EgressBlockedError` (из project) — catch: `diag({outcome:"aborted", cause})`, пробросить; **не** считать это fail-open. Сейчас catch проверяет `config.failClosed` и всегда бросает `EgressBlockedError`; для policy block бросать независимо от failClosed.
  - В `sanitizeChat`: если `msgProj.audited || toolProj.audited` — outcome `"audited"` вместо `"redacted"`; если есть и redacted, и audited — можно два diag или outcome `"audited"`? Лучше если changed → `"redacted"` + отдельный diag `"audited"` для audited-only? Проще: один diag outcome = changed ? "redacted" : (audited ? "audited" : none); stats/hits включают всё. Turn journal for `redacted` записывает; probe tests ok.
  - `filterClient`: сейчас не диагностирует успешную редакцию (только ошибки). Не менять unless needed; block throws works.
- [ ] **Step 5: turn-journal + sink**
  - `recordEgressTurn` принимает `outcome === "redacted" || outcome === "audited"`; Bucket.audit flag; summary `audit: true` if any audited (and no? even if mixed set true? maybe if all audited; simplest `bucket.audited = bucket.audited &&?`) Use `bucket.audit = true` when any audited diag; add `audit?: boolean`.
  - `egress-sink`: handle `audited`: logAudit `{action:"dlp_audit", details: statsLabel, ...}` and emitSecurityEvent `{class:"dlp", severity:"low", summary:"DLP: аудит (без блокировки)", action:"dlp_audit", success:true}`; appendLog? maybe `egress_redacted`? Use `egress_degraded`? No. We can append `egress_redacted` with content "DLP (аудит): найдено ..." only for audit? Might confuse type. Better add no session log or use `egress_redacted` with type? Keep audit in audit.jsonl + security event; no session log. `recordEgressTurn` handles UI.
  - Ensure `GuardDiagnostic.outcome` type update compiles all switches.

- [ ] **Step 6: Прогон и commit**

Run: `bun test tests/security/dlp-policy-actions.test.ts tests/security/guard-diagnostics.test.ts tests/security/egress-turn-journal.test.ts tests/cli/dlp-notice.test.ts`
Commit: `feat(dlp): add per-class policy actions, audit mode and confidence overrides`.

---

## Task 5: Response-side DLP + streaming redactor

**Files:**
- Create: `src/modules/security/data-policy/response.ts`, `src/modules/providers/sanitizing-output.ts`.
- Modify: `guard.ts`, `sanitizing.ts`, `types.ts`.
- Test: `tests/security/dlp-response-scan.test.ts`, extend `tests/providers/sanitizing-provider.test.ts`.

- [ ] **Step 1: Тесты**
  - `createGuard` с `filterOutput` (или `sanitizeResponse`): текст `api_key=sk-...` маскируется секретом; PII не маскируется при `responseClasses:["secret"]`; при `responseClasses:["secret","pii"]` маскируется телефон; `sensitiveTerms` маскируются; hidden path из `providerBlockGlobs` маскируется.
  - `streamingRedactor`/`SanitizingProvider`: FakeProvider отдаёт `sk-abcdefghij0123456789` разбитый на два чанка (`"sk-abcdefghij0123"`, `"456789"`) — суммарный текст не содержит секрет, `done`/usage сохранены; reasoning-чанки тоже очищены; tool_call arguments с секретом очищены до rehydrate.
  - при `failClosed:true` ошибка response-сканирования бросает `EgressBlockedError`; при false — проходит с диагностикой.
  - `responseScan:false` — ответ не меняется.

- [ ] **Step 2: `response.ts`**
  - `projectResponseText(text, policy)`: если !config.enabled || !config.responseScan || !text → identity. Определить классы = `responseClasses` (валидные) + `sensitiveTerms` (как pii? implement terms separately or pass config with egress pii? Simpler: compute findings via `classify(text, ctx, config)` filtered: class in responseClasses, or kind === "term"/secret from terms; plus hidden paths via `pathHiddenByPolicy` for path findings). Use masks only (`pseudonymize:false`) — reuse a helper from project.ts? Export `renderFindings` maybe refactor. To limit file size, response.ts can implement small loop using `MASK` and `pathEnd/pathHiddenByPolicy`; but duplication of redaction logic violates "single path"? Better export `projectWithPolicy(text, policy, opts: { classes?: Set<DataClass>; forceMask?: boolean })` from project.ts? Could be large. Alternative: construct a config override `{...config, pseudonymize:false, egress: {...}}` and call `projectText`? `projectText` uses enabledClasses based on target; we can pass target trusted=false and egress flags per response classes + secrets; but also field-aware and config classes. For response, tokens would pseudonymize unless set false; set `pseudonymize:false`. Path hidden detection uses `target.kind === "provider"` and pathHiddenByPolicy uses providerBlockGlobs when untrusted, so hidden paths masked and other paths? egress.paths if responseClasses includes path; if not included, paths get relative? With target untrusted and egress.paths false, path findings filtered out; hidden `file-content`? We want hidden paths always masked even if responseClasses only secret. So config override: `egress.paths = true` if responseClasses includes path? Hmm hidden path detection integrated with path finding; if we set egress.paths false, pathHiddenByPolicy not applied. Could set `egress.paths = config.responseClasses.includes("path") || config.providerBlockGlobs length >0 || apiHiddenGlobs` to mask hidden paths; but then all non-hidden paths would get relative/masked too; on response maybe okay? Requirement says hidden paths only. Maybe accept masking all paths if providerBlockGlobs nonempty? Default providerBlockGlobs empty => effective default list nonempty -> paths always masked in response even with default; not desired. Better implement own loop with shared helper.
  - Refactor project.ts into `project-core.ts`? We can create `redact.ts` exporting `applyRedactions(text, policy, findings, opts?)` used by projectText and response. But project.ts near 300; moving loop to new file reduces it. Good:
    - New `text-redact.ts` with `applyTextFindings(text, findings, policy, opts)` returning TextProjection-ish. Move core loop from project.ts; project.ts calls it. Response.ts calls it with filtered findings and `forceMask: true`, `allowedClasses`.
  - Keep logic single.
  - For hidden path check use existing `pathHiddenByPolicy`.
- [ ] **Step 3: `StreamingRedactor`**
  - `sanitizing-output.ts`: class with `push(text): string` and `flush(): string`; buffer threshold `HOLD_BACK=256`; on push: append; if length > HOLD_BACK, take prefix up to len-HOLD_BACK, run guard `filterOutput(prefix)` (if provided) and emit; on flush run remaining. This may split a secret at boundary if secret longer than 256? Most patterns >? JWT could be >256? Tail 256 holds start; if secret starts before boundary and extends beyond, the emitted prefix includes part of secret! Because we emit prefix excluding last 256; if secret length >256 it could cross. Use HOLD_BACK=512 maybe patterns unbounded (sk- 20+, base64 etc not in response unless responseClasses pii). To be safer, redact only when flush? That kills streaming. Industry tradeoff: holdback window 512 sufficient for typical secrets. Document limit; maybe regex prefix matching: hold any suffix that could begin a secret (e.g. last token after whitespace if matches partial prefix `[A-Za-z0-9_\-./+=]` and length <= 2048). Simpler: emit only up to last whitespace/quotes boundary before len-HOLD_BACK, and hold the last contiguous token up to 2048 chars. Implement `splitSafe(prefix)` keeping tail token if it looks like secret charset. Then a long token is held until boundary/flush. Good.
  - In `sanitizing.ts`: for each chunk:
    - text/reasoning: feed redactor; yield chunk with content = emitted if non-empty; if empty skip; remember pending output. On done: flush redactor(s) as text/reasoning? Need preserve ordering and chunk types. Maintain one redactor per type? Simpler one redactor for text, one for reasoning; on each type feed respective; before yielding `done`, flush both (yield text/reasoning chunks if content). On `tool_call`: apply `guard.filterOutput` to whole `arguments` string (if method exists) before rehydrateArgs; order: filter output secrets then rehydrate? If model echoes placeholder? Rehydrate tokens first? Existing rehydrate on raw arguments. If filterOutput masks `[SECRET]` from model, then rehydrate doesn't touch; fine. Do rehydrate then filter? If arguments contain secret literal from model, filter; if placeholder `<PATH:...>` rehydrated to path then filterOutput would mask path if responseClasses includes path; maybe okay but could break tool paths. We only default secret; paths not in response classes. So order filter then rehydrate? Secret in args masked; placeholders intact then rehydrate. Good.
    - Need `ProviderEgressGuard` interface add optional `filterOutput?(text: string): string`.
- [ ] **Step 4: Guard `filterOutput`**
  - If !config.enabled || !config.responseScan return text. Try `projectResponseText` and diag `operation:"filterOutput", kind:"egress", outcome:"redacted"` with stats/tokens/hits? Don't pollute provider turn journal? `recordEgressTurn` only provider target + sessionId; diag from guard has sessionId via sink; it would count output redactions in same turn summary, good maybe. Could use operation filterOutput; fine. Error -> failClosed check: if throw EgressBlockedError? For output, throwing blocks response; guard supports.
  - Add to `EgressGuard` interface? Guard is structural; `ProviderEgressGuard` optional method; EgressGuard can add optional `filterOutput?`.
- [ ] **Step 5: Прогон и commit**

Run: `bun test tests/security/dlp-response-scan.test.ts tests/providers/sanitizing-provider.test.ts tests/llm/split-token-stream.test.ts`
Commit: `feat(dlp): scan provider responses with streaming-safe redaction`.

---

## Task 6: Channel coverage (MCP, bash, symlink, web_search) + canary corpus

**Files:**
- Modify: `src/tools/file-content-tag.ts`, `tests/security/path-policy.test.ts`, `tests/tools/file-content-tag-shell.test.ts`, `tests/tools/file-content-egress.test.ts`, `tests/security/outbound-projection.test.ts`.
- Create: `tests/security/helpers/dlp-corpus.ts`, `tests/security/dlp-canary-corpus.test.ts`.
- Test: `tests/security/dlp-web-search-failclosed.test.ts` (or in outbound-projection).

- [ ] **Step 1: MCP nested args**
  - В `tagBlockedFileContent`: если `tool.tags?.includes("mcp")`, рекурсивно собрать все строковые значения из `call.arguments` (включая вложенные объекты/массивы, например `args.path` у `mcp_call`), проверить `hiddenReason`; при совпадении тегировать output. Для тулов с `pathArgs` оставить существующую логику + nested fallback.
  - Тест: mcp tool с `security.pathArgs` и без, аргумент `{ args: { path: "secret/.env" } }` → output tagged.

- [ ] **Step 2: Bash substitutions**
  - В `tagShellFileContent`: извлечь содержимое `$()` (с учётом вложенности до 2 уровней) и backticks; прогнать `commandPathTokens`/`expandToken` по внутренностям. Добавить тесты `cat $(echo secret/.env)`, `cat $(printf '%s' secret/.env)`, `` cat `echo secret/.env` ``, и негативный `echo $(date)`.

- [ ] **Step 3: Symlink tests**
  - `path-policy.test.ts`: заменить вакуумный try/catch: создать symlink (или `it.skipIf` при ошибке создания), затем `expect(hiddenReason("link.txt", base, ["private/**"])).toBe("private/**")` — проверить, что `hiddenReason` действительно канонизирует; если `hiddenReason` не делает realpath для относительного symlink, исправить `hiddenReason` (вызывать `canonicalize(path, base)`).
  - `file-content-egress.test.ts`/новый тест: symlink на `secret/.env` → `tagBlockedFileContent` тегирует.

- [ ] **Step 4: web_search failClosed**
  - Тест `projectSearchQuery("secret C:\\work\\a", ctx)` с конфигом `customRules: [{name:"boom", pattern:"("}]` (через cast, чтобы обойти валидацию) и `failClosed:true` → возвращает `"[query hidden by DLP]"`; с `failClosed:false` → возвращает исходный/проектированный текст без падения. Убедиться, что classify действительно бросает на невалидном regex (или добавить контролируемый seam `ctx.securityClassifier?`; не использовать глобальный vi.mock).

- [ ] **Step 5: Canary corpus**
  - `tests/security/helpers/dlp-corpus.ts`: массив `{name, input, canary}`; покрыть: raw `api_key=...`, base64, base64url, hex, percent, double percent, split пробелами/кавычками, zero-width, fullwidth, кириллические гомоглифы, JSON `"password":"..."`, field object `{password, userName}`, tool args/description, API/SSE, custom rule, sensitive term, response echo.
  - `dlp-canary-corpus.test.ts`: для каждого кейса прогнать через `createGuard` (external) sanitizeChat / filterClient / filterOutput, проверить отсутствие canary и наличие benign control; проверить, что benign строка не изменена. Зафиксировать счётчик кейсов (>15).
  - Обновить `tests/providers/dlp-canary.test.ts` при необходимости не дублировать.

- [ ] **Step 6: Прогон и commit**

Run: `bun test tests/security/path-policy.test.ts tests/security/dlp-web-search-failclosed.test.ts tests/tools/file-content-tag-shell.test.ts tests/tools/file-content-egress.test.ts tests/security/dlp-canary-corpus.test.ts`
Commit: `test(dlp): close MCP/bash/symlink/search coverage gaps and add canary corpus`.

---

## Task 7: UI/i18n, docs, gates

**Files:**
- Modify: `src/modules/webui/assets/js/settings/controls.ts`, `src/i18n/en.json`, `src/i18n/ru.json`, `docs/specs/README.md`, `docs/mma-features-overview.md`, `gh-pages/docs.html`.
- Tests: `tests/i18n.test.ts`, `tests/webui-i18n.test.ts`, `tests/docs-link-check.test.ts`, `tests/docs-consistency.test.ts`.

- [ ] **Step 1: Panel sections**
  - В `PANEL_SECTIONS.security` добавить секцию:
```ts
{ id: "security.dlp.rules", titleKey: "web.settings.sec.security.dlp.rules", descKey: "web.settings.sec.security.dlp.rules.desc", keys: ["security.dataPolicy.mode", "security.dataPolicy.classActions", "security.dataPolicy.confidenceOverrides", "security.dataPolicy.responseScan", "security.dataPolicy.responseClasses", "security.dataPolicy.sensitiveFields", "security.dataPolicy.secretFields", "security.dataPolicy.sensitiveTerms", "security.dataPolicy.customRules"] },
```
  - Добавить `config.key.*`/`config.desc.*` для всех новых ключей в `en.json` и `ru.json` (симметрично), `web.settings.sec.security.dlp.rules*` в обоих.

- [ ] **Step 2: Docs**
  - `docs/specs/README.md`: добавить ссылку на `2026-12-16-dlp-hardening-design.md` в раздел security/active.
  - `docs/mma-features-overview.md` и `gh-pages/docs.html`: в DLP-разделе добавить field-aware/JSON-секреты, response-side, customRules/terms/sensitiveFields, actions/audit/confidenceOverrides, новые ключи в таблицу, честные residual risks (ML/NER/OCR).
  - Не трогать `CHANGELOG.md` (правило 10).

- [ ] **Step 3: Финальные гейты**
  - `bun test tests/security tests/providers/sanitizing-provider.test.ts tests/providers/dlp-canary.test.ts tests/config/data-policy-effects.test.ts tests/config/data-policy-config.test.ts tests/tools/file-content-tag-shell.test.ts tests/tools/file-content-egress.test.ts tests/i18n.test.ts tests/webui-i18n.test.ts tests/docs-link-check.test.ts tests/docs-consistency.test.ts`
  - `bun run quality`
  - Убедиться в лимите 300 строк (гейт `tests/arch/file-size.test.ts`), отсутствии `as any`, кириллица/UTF-8 не поломана.
  - Commit: `docs(dlp): document field-aware, response scan, custom rules and actions`.

---

## Verification checklist

- [ ] Все новые тесты падали до реализации и проходят после.
- [ ] E1/E2/outbound/response используют один путь `classify` + редакцию; хендлеры не содержат проверок.
- [ ] Ключи объектов/имена тулов/схемы не редактируются.
- [ ] В diagnostics/audit/logs нет оригиналов и token id.
- [ ] `failClosed` и `audit` дают различимую диагностику с причиной.
- [ ] `bun run quality` и целевые тесты зелёные; docs-link-check зелёный.
- [ ] PFT: отмечены пункты чеклиста по факту, поле `proverki`, статус переведён.
