# AGENTS.md prompt + web `/init` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve the AGENTS.md generation prompt and make `/init` callable from `mma web` with the same tool/path restrictions as the CLI, always restored after the run.

**Architecture:** Extract a surface-neutral `applyInitContext`/`runInitTurn` engine from the CLI-only `runInit`, then add an opt-in `init` flag to the web turn dispatcher (still `submitTurnFromHost`, INV-S2) so the per-session runner gets the same prompt block and allowlists. A web command handler performs gates and starts that turn; confirmation remains delegated to the model through the existing `question`/`approve` UI.

**Tech Stack:** Bun + TypeScript (strict, NodeNext), Bun test runner, webui SSE/REST, i18n `t()` in both dictionaries.

_Plan location: project convention (`docs/specs/<date>-<topic>-plan.md`), not the skill default `docs/superpowers/plans/` — project rules win, same as for the spec._

---

### Task 1: Rewrite `INIT_SYSTEM_PROMPT` to criteria + one mini-example

**Files:**
- Modify: `src/modules/onboarding/prompts.ts:35-46`
- Test: `tests/onboarding/prompts.test.ts:23-28`

- [ ] **Step 1: Write the failing test**

Replace the existing `"init prompt is workspace-neutral and guards AGENTS.md authoring"` test body in `tests/onboarding/prompts.test.ts` with:

```ts
  it("init prompt is workspace-neutral and guards AGENTS.md authoring", () => {
    expect(INIT_SYSTEM_PROMPT).toContain("AGENTS.md");
    expect(INIT_SYSTEM_PROMPT).not.toMatch(/programmer|software engineer/i);
    expect(INIT_SYSTEM_PROMPT).toMatch(/improve it in place/i);
    expect(INIT_SYSTEM_PROMPT).toMatch(/confirm/i);
    expect(INIT_SYSTEM_PROMPT).toMatch(/do not run shell commands/i);
    expect(INIT_SYSTEM_PROMPT).toMatch(/TODO:/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/200 lines/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/language of the existing AGENTS\.md/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/do not create the file/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/re-read the file/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/Bad:/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/Good:/);
    expect(INIT_SYSTEM_PROMPT).toMatch(/never copy its commands/);
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test tests/onboarding/prompts.test.ts`
Expected: FAIL on the new `expect(...).toMatch(/TODO:/)` assertion (older prompt has no such rule).

- [ ] **Step 3: Replace the prompt**

Replace the body of `INIT_SYSTEM_PROMPT` in `src/modules/onboarding/prompts.ts` (keep the existing Russian doc comment) with:

```ts
export const INIT_SYSTEM_PROMPT = `You write or improve the workspace's AGENTS.md: instructions for future agents, not a description of the project for humans.

Workflow:
1. Inspect first with project_map, read_file, list_dir, glob, grep. The workspace may be code, docs, notes or configs — never assume a programming project. project_map is code-oriented; for non-code workspaces rely on list_dir/glob/grep.
2. If AGENTS.md exists, improve it in place. Show the full proposed file, then ask for confirmation (use the question tool) before writing. Never overwrite silently.
3. Write only what an agent cannot cheaply re-derive: non-obvious commands with their exact spelling, paths, conventions that differ from defaults, invariants, gotchas, and pointers to canonical docs. Do not copy README content, list every file, or add generic advice such as "write clean code". Unknown or unverified facts must be marked TODO: ... — never presented as facts. Reference existing Cursor/Copilot rules instead of duplicating them.
4. Use the language of the existing AGENTS.md; if none exists, use the language of the user's request. Target at most 200 lines. If there is nothing durable worth saving, say so and do not create the file.
5. Use a compact shape: a one-paragraph purpose, then short sections by decision class (how to run, where things live, rules/invariants, verification). There is no mandatory template; omit empty sections.
6. After writing, re-read the file and report what changed.

Bad: "Follow best practices. Keep code clean. The project has src/ and tests/."
Good: "Run \`bun test\`, then \`bun run quality\` — CI also enforces coverage thresholds; local green is not enough. Never edit CHANGELOG.md unless explicitly asked."
The example shows style only — never copy its commands or paths into another workspace.

Use write_file or edit_file only; do not run shell commands.`;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test tests/onboarding/prompts.test.ts`
Expected: PASS (all 5 tests, including the exact `INIT_TOOLS` order test).

- [ ] **Step 5: Commit**

```bash
git add src/modules/onboarding/prompts.ts tests/onboarding/prompts.test.ts
git commit -m "feat(prompt): criteria-based AGENTS.md authoring guide"
```

---

### Task 2: Extract the surface-neutral init engine

**Files:**
- Create: `src/modules/onboarding/init-run.ts`
- Modify: `src/modules/onboarding/init.ts:2-62`
- Test: `tests/onboarding/init-run.test.ts` (new)

- [ ] **Step 1: Write the failing test for the engine**

Create `tests/onboarding/init-run.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { join } from "path";
import { applyInitContext, runInitTurn } from "../../src/modules/onboarding/init-run";
import { INIT_SYSTEM_PROMPT, INIT_TOOLS } from "../../src/modules/onboarding/prompts";

function deps() {
  return {
    baseDir: "/tmp/ws",
    agent: { pushPromptBlock: vi.fn(), removePromptBlock: vi.fn() },
    toolCtx: {} as { toolAllowlist?: string[]; writePathAllowlist?: string[] },
    runAgent: vi.fn(async () => {}),
  };
}

describe("init engine", () => {
  it("sets block and allowlists, then restores them on success", async () => {
    const d = deps();
    let seen: string[] | undefined;
    d.runAgent.mockImplementation(async () => {
      seen = [...(d.toolCtx.toolAllowlist ?? [])];
    });
    await runInitTurn(d, "go");
    expect(seen).toEqual([...INIT_TOOLS]);
    expect(d.toolCtx.writePathAllowlist).toBeUndefined();
    expect(d.agent.pushPromptBlock).toHaveBeenCalledWith(
      expect.objectContaining({ content: INIT_SYSTEM_PROMPT, source: "onboarding" }),
    );
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });

  it("restores context even when the turn throws", async () => {
    const d = deps();
    d.runAgent.mockImplementation(async () => {
      throw new Error("boom");
    });
    await expect(runInitTurn(d, "go")).rejects.toThrow("boom");
    expect(d.toolCtx.toolAllowlist).toBeUndefined();
    expect(d.toolCtx.writePathAllowlist).toBeUndefined();
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });

  it("restores context when the caller invokes applyInitContext directly", () => {
    const d = deps();
    const restore = applyInitContext(d.agent, d.toolCtx, d.baseDir);
    expect(d.toolCtx.writePathAllowlist).toEqual([join("/tmp/ws", "AGENTS.md")]);
    restore();
    expect(d.toolCtx.toolAllowlist).toBeUndefined();
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test tests/onboarding/init-run.test.ts`
Expected: FAIL — `Cannot find module ../../src/modules/onboarding/init-run`.

- [ ] **Step 3: Create the engine**

Create `src/modules/onboarding/init-run.ts`:

```ts
// Поверхность-независимый движок онбординга: один набор ограничений на все хосты.
import { join } from "path";
import type { PromptBlock } from "../../core/types";
import { estimateTokens } from "../../llm/token-counter";
import { INIT_SYSTEM_PROMPT, INIT_TOOLS } from "./prompts";

/** Узкий срез агента и контекста тулов, нужен онбордингу. */
export interface InitAgent {
  pushPromptBlock(block: PromptBlock): void;
  removePromptBlock(block: PromptBlock): void;
}

export interface InitToolCtx {
  toolAllowlist?: readonly string[];
  writePathAllowlist?: readonly string[];
}

/**
 * Ставит гайд AGENTS.md и оба allowlist-а; возвращает функцию безусловного снятия.
 * Вызывающий ОБЯЗАН вызвать её в finally — раннер переживает несколько ходов.
 */
export function applyInitContext(agent: InitAgent, toolCtx: InitToolCtx, baseDir: string): () => void {
  const block: PromptBlock = {
    content: INIT_SYSTEM_PROMPT,
    source: "onboarding",
    label: "AGENTS.md guide",
    priority: "high",
    essential: true,
    estimatedTokens: estimateTokens(INIT_SYSTEM_PROMPT),
  };
  agent.pushPromptBlock(block);
  toolCtx.toolAllowlist = [...INIT_TOOLS];
  toolCtx.writePathAllowlist = [join(baseDir, "AGENTS.md")];
  return () => {
    agent.removePromptBlock(block);
    toolCtx.toolAllowlist = undefined;
    toolCtx.writePathAllowlist = undefined;
  };
}

/** Один ограниченный ход: снятие контекста гарантировано при любом исходе. */
export async function runInitTurn(
  deps: { agent: InitAgent; toolCtx: InitToolCtx; baseDir: string },
  input: string,
  runAgent: (input: string) => Promise<void>,
): Promise<void> {
  const restore = applyInitContext(deps.agent, deps.toolCtx, deps.baseDir);
  try {
    await runAgent(input);
  } finally {
    restore();
  }
}
```

- [ ] **Step 4: Run the engine test to verify it passes**

Run: `bun test tests/onboarding/init-run.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Turn `init.ts` into a thin adapter**

Replace lines 1-62 of `src/modules/onboarding/init.ts` with:

```ts
// Генерация/улучшение AGENTS.md: один прогон агента со строгим allowlist без bash.
import { join } from "path";
import type { ReplContext } from "../../cli/repl-commands";
import type { PreflightResult } from "../providers/preflight";
import { preflightFromConfig } from "../providers/preflight";
import { runInitTurn } from "./init-run";
import { t } from "../../i18n/index";
import { pc } from "../../ui/colors";

/** Опции генерации AGENTS.md. */
export interface RunInitOptions {
  /** Шов для тестов: подмена проверки провайдера. */
  preflight?: () => Promise<PreflightResult>;
}

/**
 * Терминальный адаптер онбординга: TTY-гейт, локализация и OutputChannel.
 * Ограничения тулов и записи задаются общим движком `init-run`.
 */
export async function runInit(ctx: ReplContext, opts: RunInitOptions = {}): Promise<boolean> {
  if (ctx.toolCtx.onboarding) {
    ctx.output.writeLine(pc.yellow(t("onboarding.already")));
    return false;
  }

  if (process.stdout.isTTY !== true) {
    ctx.output.writeLine(pc.yellow(t("onboarding.non_interactive")), "stderr");
    return false;
  }

  const check = opts.preflight ?? (() => preflightFromConfig(ctx));

  const pre = await check();
  if (!pre.ok) {
    ctx.output.writeLine(pc.yellow(t("repl.init_unavailable", { reason: pre.reason })));
    ctx.output.writeLine(t("repl.meet_unavailable_hint"));
    return false;
  }

  await runInitTurn(
    { agent: ctx.agent, toolCtx: ctx.toolCtx, baseDir: ctx.baseDir },
    t("repl.init_start_prompt", { dir: join(ctx.baseDir, "AGENTS.md") }),
    (input) => ctx.runAgent(input),
  );
  return true;
}
```

- [ ] **Step 6: Verify CLI tests still pass**

Run: `bun test tests/onboarding/init.test.ts tests/onboarding/init-run.test.ts tests/onboarding/init-write-guard.test.ts`
Expected: PASS (the existing TTY/preflight/cleanup assertions still hold; `kind` remains undefined on the block).

- [ ] **Step 7: Commit**

```bash
git add src/modules/onboarding/init-run.ts src/modules/onboarding/init.ts tests/onboarding/init-run.test.ts
git commit -m "refactor(onboarding): share init context engine across hosts"
```

---

### Task 3: Thread an opt-in `init` flag through the web turn dispatcher

**Files:**
- Modify: `src/modules/webui/session/turns.ts:31-117,183-233`
- Test: `tests/webui-init-turn.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `tests/webui-init-turn.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { join } from "path";
import { applyInitContext } from "../../src/modules/onboarding/init-run";
import { INIT_TOOLS } from "../../src/modules/onboarding/prompts";

describe("web init turn scope", () => {
  it("uses the same allowlists as the CLI engine", () => {
    const agent = { pushPromptBlock: vi.fn(), removePromptBlock: vi.fn() };
    const toolCtx: { toolAllowlist?: string[]; writePathAllowlist?: string[] } = {};
    const restore = applyInitContext(agent, toolCtx, "/tmp/ws");
    expect(toolCtx.toolAllowlist).toEqual([...INIT_TOOLS]);
    expect(toolCtx.writePathAllowlist).toEqual([join("/tmp/ws", "AGENTS.md")]);
    restore();
    expect(toolCtx.writePathAllowlist).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it (it passes on the engine, fails on dispatcher integration until Step 4)**

Run: `bun test tests/webui-init-turn.test.ts`
Expected: PASS now; after Step 4 extend it with the dispatcher assertion below.

- [ ] **Step 3: Extend the option type and route the flag**

In `src/modules/webui/session/turns.ts`, add to the imports:

```ts
import { applyInitContext } from "../../onboarding/init-run";
```

Add the extended option type right after the imports:

```ts
/** Внутренний флаг веб-команды `/init`: ход с ограничениями онбординга. */
export type WebTurnOptions = HostBridgeSubmitOptions & { init?: boolean };
```

Change these signatures in the same file:

```ts
function startTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  target: string | null,
  text: string,
  images: string[],
  token: object,
  init: boolean,
): void {
  const sessionId = target ?? "";
  let runner: SessionRunner;
  try {
    runner = s.pool.getOrCreateRunner(sessionId);
  } catch (err) {
    releaseBusy(s, token, target);
    pushState(s, target);
    throw err;
  }
  runRunnerTurn(s, runner, text, images, sessionId, token, init);
}
```

```ts
function runRunnerTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  runner: SessionRunner,
  text: string,
  images: string[],
  sessionId: string,
  token: object,
  init: boolean,
): void {
```

Inside `runRunnerTurn`, immediately before `runAgent.run(text)` (`turns.ts:106`) insert:

```ts
  // INV-I2: ограничения /init живут ровно один ход и снимаются в finally,
  // даже если ход прерван или агент упал.
  const restoreInit =
    init && runner.toolCtx && s.workspace
      ? applyInitContext(runner.agent, runner.toolCtx, s.workspace)
      : null;
  const turn = runAgent.run(text);
  if (restoreInit) void turn.finally(restoreInit).catch(() => {});
```

Replace the existing `runAgent.run(text).catch(...)` with `turn.catch(...)` (body unchanged).

In `dispatchTurn`, change the signature and the busy branch; init never joins the FIFO because a queued turn would lose its restrictions:

```ts
function dispatchTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  parsed: { text: string; images: string[]; target: string; clientTz?: ClientTz },
  init: boolean,
): SubmitOutcome {
  const { text, images, target, clientTz } = parsed;
  if (clientTz) s.pool.setClientTz(target, clientTz);
  if (s.pool.isBusy(target) && init) return { ok: false, status: 409, error: "busy" };
  if (s.pool.isBusy(target)) {
    const queued = s.pool.enqueue(target, text, images, target);
    if (queued === null) return { ok: false, status: 429, error: "queue_full" };
    pushState(s, target);
    return {
      ok: true,
      sessionId: target,
      queued: s.pool.totalQueued(),
      queuedForSession: s.pool.queueLen(target),
      id: queued.id,
    };
  }
  const token = reserveBusy(s, target);
  pushState(s, target);
  try {
    startTurn(s, target, text, images, token, init);
  } catch {
    return { ok: false, status: 500, error: "spawn_failed" };
  }
  return { ok: true, sessionId: target };
}
```

Change `submitTurnFromHost` to use the new type and pass the flag:

```ts
export async function submitTurnFromHost(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  text: string,
  opts: WebTurnOptions = {},
): Promise<SubmitOutcome> {
  const parsed = validatePost(s, {
    text,
    images: opts.images ?? [],
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.clientTz ? { clientTz: opts.clientTz } : {}),
  });
  if ("error" in parsed) return { ok: false, status: parsed.status, error: parsed.error };
  return dispatchTurn(s, parsed, opts.init === true);
}
```

- [ ] **Step 4: Add the dispatcher assertion to the test**

Append to `tests/webui-init-turn.test.ts`:

```ts
import { submitTurnFromHost } from "../../src/modules/webui/session/turns";
import { createWebUiState } from "../../src/modules/webui/state";
import { DEFAULTS } from "../../src/config/defaults";
import { meta, fakeSessions } from "./helpers/webui-commands";

it("rejects an init turn into a busy session instead of queueing it", async () => {
  const s = createWebUiState();
  s.config = structuredClone(DEFAULTS);
  s.workspace = "/tmp/ws";
  s.sessionManager = fakeSessions([meta("ses_1", "work", true)], "ses_1");
  s.pool.reserve("ses_1");
  const outcome = await submitTurnFromHost(s, "go", { sessionId: "ses_1", init: true });
  expect(outcome).toMatchObject({ ok: false, status: 409, error: "busy" });
  expect(s.pool.queueLen("ses_1")).toBe(0);
});
```

- [ ] **Step 5: Run tests and commit**

Run: `bun test tests/webui-init-turn.test.ts tests/onboarding/init-run.test.ts tests/webui-commands.test.ts`
Expected: PASS.

```bash
git add src/modules/webui/session/turns.ts tests/webui-init-turn.test.ts
git commit -m "feat(webui): opt-in init scope for one per-session turn"
```

---

### Task 4: Web `/init` command handler, catalog and i18n

**Files:**
- Create: `src/modules/webui/chat/init-command.ts`
- Modify: `src/modules/webui/chat/commands.ts:22,29-45,58,79-88`
- Modify: `src/core/commands/spec.ts:222-227`
- Modify: `src/i18n/en.json`, `src/i18n/ru.json`
- Test: `tests/webui-init-command.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `tests/webui-init-command.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { makeInitHandler } from "../../src/modules/webui/chat/init-command";
import { makeHarness } from "../helpers/webui-commands";

function handlerWith(harness: ReturnType<typeof makeHarness>, submit = async () => ({ ok: true as const, sessionId: "ses_1" })) {
  return makeInitHandler(harness.state, {
    submit,
    preflight: async () => ({ ok: true, reason: "ok", ms: 1 }),
  });
}

describe("web /init", () => {
  it("starts one init turn in the active session", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    const calls: Array<{ text: string; opts: unknown }> = [];
    const run = async (text: string, opts: unknown) => {
      calls.push({ text, opts });
      return { ok: true as const, sessionId: "ses_1" };
    };
    const lines: string[] = [];
    await handlerWith(h, run)([], (line) => lines.push(line));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.opts).toMatchObject({ sessionId: "ses_1", init: true });
    expect(calls[0]?.text).toContain("AGENTS.md");
    expect(lines.join("\n")).toContain("AGENTS.md");
  });

  it("refuses when the session is busy", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    h.state.pool.reserve("ses_1");
    const lines: string[] = [];
    let submitted = false;
    await handlerWith(h, async () => {
      submitted = true;
      return { ok: true as const, sessionId: "ses_1" };
    })([], (line) => lines.push(line));
    expect(submitted).toBe(false);
    expect(lines.join("\n")).toMatch(/busy|занят/);
  });

  it("refuses when preflight fails", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    const lines: string[] = [];
    await makeInitHandler(h.state, {
      preflight: async () => ({ ok: false, reason: "no-model", ms: 1 }),
    })([], (line) => lines.push(line));
    expect(lines.join("\n")).toContain("no-model");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test tests/webui-init-command.test.ts`
Expected: FAIL — module `init-command` does not exist.

- [ ] **Step 3: Create the handler**

Create `src/modules/webui/chat/init-command.ts`:

```ts
// Веб-вызов /init: гейты + один ограниченный агентский ход через INV-S2.
import { join } from "path";
import { t } from "../../../i18n/index";
import type { PreflightResult } from "../../providers/preflight";
import { preflightFromConfig } from "../../providers/preflight";
import { isSessionBusy } from "../session/session-status";
import { submitTurnFromHost, type SubmitOutcome, type WebTurnOptions } from "../session/turns";
import type {
  ConfigStore,
  HttpTransport,
  RuntimeState,
  SessionStore,
  SseTransport,
  WorkspaceStore,
} from "../state";
import { activeMeta, type Handler } from "./commands-shared";

type InitState = SessionStore &
  ConfigStore &
  WorkspaceStore &
  RuntimeState &
  SseTransport &
  HttpTransport;

export interface InitHandlerDeps {
  /** Шов для тестов: реальный вызов идёт в submitTurnFromHost. */
  submit?: (text: string, opts: WebTurnOptions) => Promise<SubmitOutcome>;
  preflight?: () => Promise<PreflightResult>;
}

export function makeInitHandler(state: InitState, deps: InitHandlerDeps = {}): Handler {
  const submit = deps.submit ?? ((text, opts) => submitTurnFromHost(state, text, opts));
  const preflight =
    deps.preflight ?? (() => preflightFromConfig({ config: state.config }));

  return async (_args, out) => {
    const meta = activeMeta(state);
    if (!meta) {
      out(t("web.init.no_session"));
      return;
    }
    if (!state.workspace) {
      out(t("web.init.no_workspace"));
      return;
    }
    if (isSessionBusy(state, meta.id)) {
      out(t("web.init.busy"));
      return;
    }
    if (!state.config) {
      out(t("web.config.unavailable"));
      return;
    }
    const pre = await preflight();
    if (!pre.ok) {
      out(t("web.init.unavailable", { reason: pre.reason }));
      return;
    }
    out(t("web.init.started"));
    const outcome = await submit(
      t("repl.init_start_prompt", { dir: join(state.workspace, "AGENTS.md") }),
      { sessionId: meta.id, init: true },
    );
    if (!outcome.ok) out(t("web.init.failed", { reason: outcome.error }));
  };
}
```

- [ ] **Step 4: Register the handler without moving it into the gate-scanned file**

In `src/modules/webui/chat/commands.ts`:
- extend the import on line 22 with `type HttpTransport`:
  `import { broadcast, type SessionStore, type ConfigStore, type WorkspaceStore, type SseTransport, type RuntimeState, type HttpTransport } from "../state";`
- add imports:
  `import { makeInitHandler } from "./init-command";`
- add to `HELP` after `/reload`:
  `{ usage: "/init", descKey: "web.command.init" },`
- extend `WebCommandDeps.state` on line 58 with `& HttpTransport`
- add to the `handlers` map on line 79: `init: makeInitHandler(state),`

The catalog gate (`tests/core/command-catalog.test.ts:108-112`) scans `commands.ts` for `^    init:`, so keeping the map entry here is required.

- [ ] **Step 5: Expose `/init` to the web surface**

In `src/core/commands/spec.ts`, replace the init entry with:

```ts
  {
    name: "init",
    descriptionKey: "repl.init",
    usageKey: "repl.init_usage",
    group: "agent",
    surfaces: ["terminal", "tui", "web"],
  },
```

- [ ] **Step 6: Add i18n keys in both dictionaries**

Add to `src/i18n/en.json` near `"web.command.reload"` (line 2318):

```json
  "web.command.init": "generate or improve AGENTS.md for this workspace",
  "web.init.no_session": "no active session — open a chat first",
  "web.init.no_workspace": "workspace is not configured",
  "web.init.busy": "this chat is busy — try /init when it finishes",
  "web.init.unavailable": "provider unavailable: {reason}",
  "web.init.started": "generating AGENTS.md — confirm the proposal in the chat before it is written",
  "web.init.failed": "could not start /init: {reason}",
```

Add the same keys to `src/i18n/ru.json` near `"web.command.reload"` with Russian values (`"создать или улучшить AGENTS.md для этой папки"`, etc.). Keep `en`/`ru` symmetric.

- [ ] **Step 7: Update the stale built-in skill description**

In `src/modules/skills/builtin/mma-user-guide.md:93-94`, replace the claim that `mma agents init` scaffolds agent definitions with: it creates or improves the workspace `AGENTS.md`.

- [ ] **Step 8: Run tests and commit**

Run: `bun test tests/webui-init-command.test.ts tests/core/command-catalog.test.ts tests/webui-i18n.test.ts tests/i18n.test.ts tests/webui-commands.test.ts`
Expected: PASS.

```bash
git add src/modules/webui/chat/init-command.ts src/modules/webui/chat/commands.ts src/core/commands/spec.ts src/i18n/en.json src/i18n/ru.json src/modules/skills/builtin/mma-user-guide.md tests/webui-init-command.test.ts
git commit -m "feat(webui): expose /init in the command palette"
```

---

### Task 5: Full gates, live check, integration

**Files:** none (verification and merge)

- [ ] **Step 1: Run the full local suite**

Run: `bun test`
Expected: all tests PASS.

- [ ] **Step 2: Run quality gates**

Run: `bun run quality`
Expected: typecheck + frontend + arch + lint + fallow PASS. Watch `file-size` (`commands.ts` grew by 2 lines, must stay ≤300) and `command-catalog`/`webui-i18n`.

- [ ] **Step 3: Live browser check**

Start `mma web` in the background with an isolated `MMA_CONFIG_DIR` and a scratch workspace; open the page with the `browse` tool (not Playwright), send `/init`, verify:
1. `/init` is present in `/api/commands` and autocomplete.
2. A generated proposal appears in the feed and a `question`/`approve` block is rendered.
3. After confirmation, the scratch workspace's `AGENTS.md` exists and follows the new criteria.
4. A normal next message in the same tab has no init prompt block and full tool access (no allowlist leak).
Record evidence (session id + screenshot/observation) in the PFT task comment.

- [ ] **Step 4: Merge and close out**

Merge `feat/web-init-agents-md` into `dev` locally with a plain merge after green gates; mark PFT checklist items in order (`Протестировано`, `Проверено в браузере`, `Смержено`, `Удалена ветка и ворктри`), set `proverki` values accordingly, then move the task to «Готово». Delete the branch and remove the worktree only after the merge is verified.

**Do not touch `CHANGELOG.md`** — no explicit user request.
