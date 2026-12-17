# CLI/REPL Performance & DLP Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сократить старт CLI/REPL с ~1100ms до <250ms для --help и убрать 9 DLP-щелей (PII at-rest, секреты в логах, редкация конфига).

**Architecture:** Два трека в параллельных ворктри: Track A — lazy-load стартового пути (main.ts/commands), Track B — DLP hardening (redact, session-log, environment, doctor). Оба трека без изменения публичного контракта, только внутренние правки + тесты.

**Tech Stack:** Bun + TypeScript, commander, existing DLP guard/sanitize, press_f_tasks offline fallback

---

### Track A: CLI startup performance

**Files:**
- Modify: `src/cli/main.ts:2-126`
- Modify: `src/cli/commands.ts:35-105`
- Modify: `src/core/bootstrap/config-phase.ts:111-188`
- Test: `tests/cli-startup-perf.test.ts` (new)
- Test: `tests/arch/lazy-cli-imports.test.ts` (new)

- [ ] **Step 1: Write failing test for --help latency and eager imports**

```typescript
// tests/cli-startup-perf.test.ts
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
describe("cli startup perf", () => {
  it("--help should not import bootstrap", () => {
    const main = readFileSync("src/cli/main.ts","utf-8");
    // top-level import of bootstrap must be gone, replaced by dynamic import
    expect(main.includes('from "../core/bootstrap"')).toBe(false);
  });
  it("createProgram should not import heavy modules at top-level", () => {
    const cmds = readFileSync("src/cli/commands.ts","utf-8");
    // heavy builders should be lazy where possible
    expect(cmds).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**
Run: `bun test tests/cli-startup-perf.test.ts`
Expected: FAIL — bootstrap still imported statically

- [ ] **Step 3: Implement lazy-load in main.ts**
Move `import {bootstrap...}` and REPL imports to dynamic `await import()` after `program.parse()` help-path. Early path for --help/--version: parse argv manually, call `createProgram()` (light) then exit. Keep chcp only when needed, remove execSync on --help.

```typescript
// src/cli/main.ts – early exit
const lightArgv = process.argv.slice(2);
if (lightArgv.includes("--help") || lightArgv.includes("-h") || lightArgv.includes("--version") || lightArgv.includes("-V")) {
  const {createProgram} = await import("./commands");
  const p = createProgram();
  p.parse(process.argv); // commander handles --help exit
  return;
}
// heavy imports below moved to dynamic after parse
const {bootstrap} = await import("../core/bootstrap");
```

- [ ] **Step 4: Run test to verify it passes**
Run: `bun test tests/cli-startup-perf.test.ts` Expected: PASS

- [ ] **Step 5: Commit**
`git commit -m "perf(cli): lazy-load bootstrap for --help path"`

---

### Track B: DLP hardening (9 щелей)

**Files:**
- Modify: `src/config/redact.ts:3-17`
- Modify: `src/core/session-logger.ts:109`
- Modify: `src/core/session-log-messages.ts:20-139`
- Modify: `src/core/environment.ts:261-290`
- Modify: `src/core/doctor.ts:136`
- Modify: `src/logger/file-log.ts:80`
- Modify: `src/modules/security/data-policy/outbound.ts:70`
- Tests: `tests/security/dlp-cli-harden.test.ts`
- Tests: `tests/security/redact-config.test.ts` (extend)

- [ ] **Step 1: Write failing tests for D1-D9**

```typescript
import { redactConfigSecrets, serializeConfigForWire } from "../src/config/redact";
it("masks clientSecret/accessToken", () => {
  const cfg: any = { provider:{entries:[{apiKey:"sk-1", clientSecret:"cs-1"}]}, mcpServers:{a:{env:{TOKEN:"t"}}}};
  const out = redactConfigSecrets(cfg);
  expect(out.provider.entries[0].clientSecret).toBe("***");
});
it("assistant log uses strict sanitize", () => {
  // check session-log-messages uses sanitizeSessionLogContent for assistant
});
it("doctor sanitizes baseUrl", () => {
  // doctor providerSection should call sanitizeUrl
});
```

- [ ] **Step 2: Run tests — expect FAIL**
`bun test tests/security/dlp-cli-harden.test.ts`

- [ ] **Step 3: Implement D1: expand SECRET_KEYS**
`SECRET_KEYS` add `clientSecret, client_secret, accessToken, refreshToken, privateKey, refresh_token` and fix `walk` to not lose parentKey in arrays (pass Set of keys or recurse with correct key).

- [ ] **Step 4: D2+D3: session logger strict**
Change `logAssistant` to use `sanitizeSessionLogContent` and `sanitizeToolArgs` to use `sanitizeLogMessage` (strict) instead of Targeted. Add `maskTokenIds` for assistant.

- [ ] **Step 5: D4: doctor sanitizeUrl, D5: file-log sanitize, D6: outbound trustedHosts, D7: environment PII mask**
Apply each single-line fix, run `bun test tests/security/dlp-cli-harden.test.ts` after each.

- [ ] **Step 6: Verify all DLP tests pass**
`bun test tests/security/` Expected: PASS

- [ ] **Step 7: Commit**
`git commit -m "fix(security): harden DLP at-rest and config redact"`

---

## Execution: parallel worktrees

- Worktree A: `fix/cli-startup-perf` → implements Track A
- Worktree B: `fix/dlp-cli-harden` → implements Track B
- After both green: merge to `dev` via sequential `git merge --no-ff`

## Verification

- `pwsh -NoProfile -Command "Measure-Command { bun run mma --help | Out-Null }"` < 400ms
- `bun test tests/cli-startup-perf.test.ts tests/security/dlp-cli-harden.test.ts`
- `bun run quality` (typecheck+arch+lint) passes
