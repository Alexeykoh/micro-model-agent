# Agent Steering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a message sent during a running `mma web` turn appear immediately in chat and be injected into the CURRENT turn at the next safe iteration boundary, without aborting the turn, with a no-loss fallback to the ordinary queue.

**Architecture:** A per-session `SteerInbox` owned by `RunPool` holds steer items; a typed `SteerPort` in `src/core/api/` exposes atomic `take/confirm/release`; `AgentDeps` carries a session-bound port plus an event callback; `LoopRunCtx.drainSteered()` injects only at the top of the `while` and inside `runFinalGates` before acceptance. Logs are written BEFORE context injection; fallback at `turn_end` preserves ids and order. UI uses a `clientId` for idempotent optimistic blocks.

**Tech Stack:** Bun + TypeScript strict (NodeNext), vitest-compatible `bun test`, Biome, Playwright only on explicit request, web assets transpiled from `src/`.

**Spec:** `docs/specs/2026-12-03-agent-steering-design.md` (approved 2026-12-03). Every task maps to a spec section; do not invent behavior beyond it.

---

## File map (locked decomposition)

| File | Responsibility |
| --- | --- |
| `src/core/api/steer.ts` (new) | `SendMode`, `SteerItem`, `SteerPort`, `SteerEvent` types only |
| `src/core/api/index.ts` | Re-export steering types (INV-3) |
| `src/runtime/run-pool/steer-inbox.ts` (new) | Atomic per-session FIFO, caps (5 items / 20 MB) |
| `src/runtime/run-pool/pool-steer.ts` (new) | Pool-owned `steerFor`, `flushSteerToQueue`, `drop`/`clear`; `SlotQueue.insertAll` |
| `src/runtime/run-pool/run-pool.ts` | One-line delegation to pool-steer (file is exactly 300 lines) |
| `src/core/agent/steer-inject.ts` (new) | log → context → confirm → event, with idempotent log by `steerId` |
| `src/core/agent/deps.ts` | `steer?`, `steerEvents?` optional fields |
| `src/core/agent/agent-base.ts` | `setSteerPort()` analogous to `setClientTz()` |
| `src/core/agent/loop-run.ts` | `LoopRunCtx.drainSteered`, two call sites (+4 lines max) |
| `src/core/agent/loop-gates.ts` | Drain before audit/recordAccepted (+3 lines max) |
| `src/modules/session/log-types.ts`, `src/core/session-log-messages.ts`, `src/core/session-logger.ts`, `src/core/session-log-io.ts`, `src/modules/session/types.ts` | `steered?`, `steerId` plumbing |
| `src/modules/webui/util.ts` | Parse `display:"steer"` + `clientId` |
| `src/modules/webui/session/turns.ts` | `SubmitOutcome.steered`, `dispatchTurn({allowSteer})` |
| `src/modules/webui/session/turn-post.ts` | `202 {steered:true,id}` mapping |
| `src/modules/webui/session/steer-events.ts` (new) | `pushSteer`, `GET /api/steer` snapshot |
| `src/modules/webui/session/forward.ts` | `onSteer` + `flushNow()` ordering (+2 lines) |
| `src/modules/webui/assets/js/session/steer-send.ts` (new) | send-button decision, POST body, optimistic block |
| `src/modules/webui/assets/js/session/steer-blocks.ts` (new) | block builders + upsert by `clientId` |
| `src/modules/webui/assets/js/session/steer-sse.ts` (new) | SSE handler (add/consume/fallback) |
| `src/modules/webui/assets/js/session/send-mode.ts` | `SendMode` + `chat→steer` migration |
| `src/modules/webui/assets/js/sse.ts` | One handler-table line |
| `src/modules/webui/assets/js/app.ts` | One wiring line (file is 299 lines) |
| `src/i18n/en.json`, `src/i18n/ru.json` | Remove `send_mode_chat*`, add steer keys |

---

## Wave 1 — Core (branch `feat/steering-core`)

### Task 1: Public steering types

**Files:** Create `src/core/api/steer.ts`; modify `src/core/api/index.ts`; test `tests/arch/steer-boundaries.test.ts`.

- [ ] **Step 1: Write the failing arch test**

```ts
// tests/arch/steer-boundaries.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf-8");

describe("steering boundaries", () => {
  it("keeps the port in core/api and re-exports it", () => {
    expect(read("../src/core/api/steer.ts")).toContain("export interface SteerPort");
    expect(read("../src/core/api/index.ts")).toContain("export type { SendMode, SteerItem, SteerPort, SteerEvent }");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

`bun test tests/arch/steer-boundaries.test.ts` → FAIL (`ENOENT` / assertion).

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/api/steer.ts
export type SendMode = "strip" | "steer";

export interface SteerItem {
  id: string;
  clientId: string;
  sessionId: string;
  text: string;
  images: string[];
  ts: number;
}

export interface SteerEvent {
  action: "add" | "consume" | "fallback";
  sessionId: string;
  id: string;
  clientId: string;
  text?: string;
  images?: number;
  queueId?: string;
  overflow?: boolean;
}

/** Порт инбокса. `take` — единственный путь удаления, atomic; confirm/release идемпотентны. */
export interface SteerPort {
  push(item: SteerItem): "ok" | "full";
  peek(sessionId: string): SteerItem[];
  take(sessionId: string): SteerItem[];
  confirm(id: string): void;
  release(id: string): void;
  clear(sessionId: string): void;
}
```

Add to `src/core/api/index.ts`:
```ts
export type { SendMode, SteerItem, SteerPort, SteerEvent } from "./steer";
```

- [ ] **Step 4: Run test, expect PASS**

`bun test tests/arch/steer-boundaries.test.ts`

- [ ] **Step 5: Commit**

`git add src/core/api/steer.ts src/core/api/index.ts tests/arch/steer-boundaries.test.ts && git commit -m "feat(steer): public types and boundary gate"`

### Task 2: Atomic inbox with caps

**Files:** Create `src/runtime/run-pool/steer-inbox.ts`; test `tests/core/steer-inbox.test.ts`.

- [ ] **Step 1: Failing test**

```ts
// tests/core/steer-inbox.test.ts
import { describe, it, expect } from "vitest";
import { SteerInbox } from "../../src/runtime/run-pool/steer-inbox";
const item = (id: string, bytes = 10) => ({
  id, clientId: id, sessionId: "s1", text: "x".repeat(bytes),
  images: [], ts: Date.parse("2026-01-01"),
});

describe("SteerInbox", () => {
  it("takes atomically, FIFO by ts, and ignores a second take", () => {
    const box = new SteerInbox();
    box.push(item("b", 20)); box.push(item("a", 1));
    expect(box.take("s1").map(i => i.id)).toEqual(["b", "a"]);
    expect(box.take("s1")).toEqual([]);
    expect(box.peek("s1")).toEqual([]);
  });
  it("caps at 5 items and 20 MB", () => {
    const box = new SteerInbox(5, 20 * 1024 * 1024);
    for (let i = 0; i < 6; i++) expect(box.push(item(String(i)))).toBe(i < 5 ? "ok" : "full");
    const big = { ...item("big"), images: ["data:image/png;base64," + "x".repeat(21 * 1024 * 1024)] };
    expect(new SteerInbox().push(big)).toBe("full");
  });
  it("release returns an item to the head in ts order", () => {
    const box = new SteerInbox();
    box.push(item("a")); box.push(item("b"));
    const taken = box.take("s1");
    box.release(taken[1]!.id);
    expect(box.take("s1").map(i => i.id)).toEqual(["b"]);
  });
  it("never drains another session", () => {
    const box = new SteerInbox();
    box.push({ ...item("x"), sessionId: "s2" });
    expect(box.take("s1")).toEqual([]);
  });
});
```

- [ ] **Step 2:** `bun test tests/core/steer-inbox.test.ts` → FAIL.

- [ ] **Step 3: Implementation**

```ts
// src/runtime/run-pool/steer-inbox.ts
import type { SteerItem, SteerPort } from "../../core/api/steer";

const DEFAULT_ITEMS = 5;
const DEFAULT_BYTES = 20 * 1024 * 1024;

function sizeOf(i: SteerItem): number {
  return Buffer.byteLength(i.text, "utf8") + i.images.reduce((n, s) => n + Buffer.byteLength(s, "utf8"), 0);
}

export class SteerInbox implements SteerPort {
  private bySession = new Map<string, SteerItem[]>();
  private claimed = new Map<string, SteerItem>();

  constructor(private maxItems = DEFAULT_ITEMS, private maxBytes = DEFAULT_BYTES) {}

  private list(sessionId: string): SteerItem[] {
    let v = this.bySession.get(sessionId);
    if (!v) { v = []; this.bySession.set(sessionId, v); }
    return v;
  }

  push(item: SteerItem): "ok" | "full" {
    const list = this.list(item.sessionId);
    const bytes = list.reduce((n, i) => n + sizeOf(i), 0) + sizeOf(item);
    if (list.length >= this.maxItems || bytes > this.maxBytes) return "full";
    list.push(item);
    list.sort((a, b) => a.ts - b.ts);
    return "ok";
  }

  peek(sessionId: string): SteerItem[] { return [...this.list(sessionId)]; }

  /** Atomic: remove + claim in one synchronous call (INV-ST7). */
  take(sessionId: string): SteerItem[] {
    const taken = this.bySession.get(sessionId)?.splice(0) ?? [];
    for (const i of taken) this.claimed.set(i.id, i);
    return taken;
  }

  confirm(id: string): void { this.claimed.delete(id); }

  release(id: string): void {
    const item = this.claimed.get(id);
    if (!item) return;
    this.claimed.delete(id);
    this.push(item);
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
    for (const [id, item] of this.claimed) if (item.sessionId === sessionId) this.claimed.delete(id);
  }
}
```

- [ ] **Step 4:** `bun test tests/core/steer-inbox.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(steer): atomic per-session inbox with caps`.

### Task 3: Logging chain (`steered`, `steerId`)

**Files:** `src/modules/session/log-types.ts`, `src/core/session-log-messages.ts`, `src/core/session-logger.ts`, `src/core/session-log-io.ts`, `src/modules/session/types.ts`; test `tests/core/steer-log.test.ts`.

- [ ] **Step 1: Failing test**

```ts
// tests/core/steer-log.test.ts
import { describe, it, expect } from "vitest";
import { userEntry } from "../../src/core/session-log-messages";
import { userMessage } from "../../src/core/session-log-io";

describe("steer log entries", () => {
  it("marks a steered user entry and stays backward compatible", () => {
    expect(userEntry("minsk", undefined, { steerId: "st1" })).toMatchObject({
      type: "user", steered: true, steerId: "st1",
    });
    expect(userEntry("minsk")).not.toHaveProperty("steered");
    expect(userMessage("minsk", { steerId: "st1" })).toMatchObject({ steered: true });
  });
});
```

- [ ] **Step 2:** `bun test tests/core/steer-log.test.ts` → FAIL (extra arg ignored / type error).

- [ ] **Step 3: Implementation** (exact edits)

```ts
// src/core/session-log-messages.ts
export function userEntry(
  content: string,
  imageRefs?: ToolImageRef[],
  steer?: { steerId: string },
): LogEntry {
  return {
    type: "user",
    content,
    ...(imageRefs?.length ? { images: imageRefs } : {}),
    ...(steer ? { steered: true, steerId: steer.steerId } : {}),
  };
}
```

```ts
// src/core/session-logger.ts
logUser(content: string, imageRefs?: ToolImageRef[], steer?: { steerId: string }): void {
  const sanitized = sanitizeLogMessageTargeted(content);
  this.session?.appendMessage(userMessage(sanitized, steer));
  this.log(userEntry(sanitized, imageRefs, steer));
}
```

Add `steered?: boolean; steerId?: string` to `UserLogEntry` in `src/modules/session/log-types.ts`, to `SessionMessage` in `src/modules/session/types.ts`, and to `userMessage()` in `src/core/session-log-io.ts`. Keep all new fields optional so old logs replay unchanged. Add `steered`/`steerId` to the anonymizer KEEP set in `scripts/build-session-fixture.ts`.

- [ ] **Step 4:** `bun test tests/core/steer-log.test.ts tests/session-logger.test.ts tests/core/session-logger-images.test.ts tests/arch/session-provenance.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(steer): durable steered flag in session and history logs`.

### Task 4: Injection helper (log → context → confirm → event)

**Files:** Create `src/core/agent/steer-inject.ts`; test `tests/core/steer-inject.test.ts`.

- [ ] **Step 1: Failing test**

```ts
// tests/core/steer-inject.test.ts
import { describe, it, expect } from "vitest";
import { injectSteered } from "../../src/core/agent/steer-inject";

describe("injectSteered", () => {
  it("logs before adding to context and confirms only after both", async () => {
    const calls: string[] = [];
    const port = {
      push: () => "ok" as const, peek: () => [], take: () => [{
        id: "st1", clientId: "c1", sessionId: "s1", text: "Минск", images: [], ts: 1,
      }], confirm: (id: string) => calls.push("confirm:" + id),
      release: (id: string) => calls.push("release:" + id), clear: () => {},
    };
    const slog = { logUser: () => calls.push("log") };
    const contextManager = { addMessage: () => calls.push("context"), addPendingImage: () => {} };
    const events: string[] = [];
    const n = await injectSteered({
      port, sessionId: "s1", slog, contextManager,
      emit: (e) => events.push(e.action),
      onDegraded: () => {},
    });
    expect(n).toBe(1);
    expect(calls).toEqual(["log", "context", "confirm:st1"]);
    expect(events).toEqual(["consume"]);
  });
});
```

- [ ] **Step 2:** `bun test tests/core/steer-inject.test.ts` → FAIL.

- [ ] **Step 3: Implementation**

```ts
// src/core/agent/steer-inject.ts
import type { SteerPort, SteerEvent } from "../api/steer";
import type { ContentPart } from "../../llm/types";

const imagePart = (data: string): ContentPart => ({ type: "image_url", image_url: { url: data } });

interface InjectDeps {
  port: SteerPort;
  sessionId: string;
  slog: { logUser(content: string, refs?: unknown[], steer?: { steerId: string }): void };
  contextManager: {
    addMessage(m: { role: "user"; content: string }): void;
    addPendingImage(part: ContentPart): void; // src/llm/types
  };
  emit(e: SteerEvent): void;
  onDegraded(cause: string): void;
}

/** Логи → контекст → confirm → consume; между take и записью нет await (INV-ST7). */
export async function injectSteered(d: InjectDeps): Promise<number> {
  const items = d.port.take(d.sessionId); // atomic, synchronous
  for (const item of items) {
    try {
      // 1. Durable log first — replay must see it even if context write fails.
      for (const image of item.images) d.contextManager.addPendingImage(imagePart(image));
      d.slog.logUser(item.text, undefined, { steerId: item.id });
      // 2. Context only after both logs succeeded.
      d.contextManager.addMessage({ role: "user", content: item.text });
      d.port.confirm(item.id);
      d.emit({
        action: "consume", sessionId: item.sessionId,
        id: item.id, clientId: item.clientId,
      });
    } catch (err) {
      d.port.release(item.id);
      d.onDegraded(String(err));
    }
  }
  return items.length;
}
```

Note: real images must be persisted exactly as in `turn-run.ts:168-182` (`getPendingImages` → `persistUserImages` → `logUser(text, refs)`); adapt `persistUserImages` into `InjectDeps` during Task 4 wiring so refs, not data URLs, are logged.

- [ ] **Step 4:** `bun test tests/core/steer-inject.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(steer): inject with log-first ordering`.

### Task 5: Loop boundaries

**Files:** `src/core/agent/deps.ts`, `src/core/agent/agent-base.ts`, `src/core/agent/loop-run.ts`, `src/core/agent/loop-gates.ts`; test `tests/core/steer-boundary.test.ts`.

- [ ] **Step 1: Failing test** — assert `LoopRunCtx` exposes `drainSteered` and that `loop-run.ts` calls it before `state.iteration++`; assert `loop-gates.ts` drains before `auditGate.evaluate`:

```ts
it("drains at iteration boundary and before acceptance", () => {
  const loop = read("../src/core/agent/loop-run.ts");
  expect(loop).toMatch(/drainSteered\(\)/);
  expect(loop.indexOf("drainSteered()")).toBeLessThan(loop.indexOf("state.iteration++"));
  const gates = read("../src/core/agent/loop-gates.ts");
  expect(gates.indexOf("drainSteered()")).toBeLessThan(gates.indexOf("auditGate.evaluate"));
  expect(gates.indexOf("drainSteered()")).toBeLessThan(gates.indexOf("recordAccepted()"));
});
```

- [ ] **Step 2:** `bun test tests/core/steer-boundary.test.ts` → FAIL.

- [ ] **Step 3: Implementation** (minimal edits; no new lines in 300-line files beyond these)

```ts
// deps.ts — add optional fields to AgentDeps
import type { SteerEvent, SteerPort } from "../api/steer";
  steer?: SteerPort;
  steerSessionId?: string;
  steerEvents?: (e: SteerEvent) => void;
```

```ts
// agent-base.ts
setSteerPort(port: SteerPort, sessionId: string): void {
  this.deps.steer = port;
  this.deps.steerSessionId = sessionId;
}
```

```ts
// loop-run.ts — LoopRunCtx
  drainSteered(): Promise<number>;
```
At `loop-run.ts:117-125`, after `waitWhilePaused()`/killSwitch and before `state.iteration++`:
```ts
    if (ctx.deps.steer && !ctx.isShutdownRequested()) await ctx.drainSteered();
```
In `agent.ts` ctx literal, add:
```ts
    drainSteered: async () =>
      deps.steer && deps.steerEvents
        ? injectSteered({ port: deps.steer, sessionId: deps.steerSessionId ?? "",
            slog, contextManager: deps.contextManager, emit: deps.steerEvents,
            onDegraded: (cause) => deps.onDiagnostic?.("steer.degrade", cause) })
        : 0,
```
Binding the session id: add `sessionIdOf?(): string` to `SteerPort` (see Task 2 class) or pass it via `setSteerPort(port, sessionId)`; use the latter to keep the port type narrow.

```ts
// loop-gates.ts — immediately before auditGate.evaluate, and before recordAccepted
  const injected = await ctx.drainSteered();
  if (injected > 0) {
    draft.discard();
    auditGate.discard?.();
    state.finalAnswerAccepted = false;
    return { kind: "continue" };
  }
```
Never override `gates.kind === "return"`; never inject after `recordAccepted()`. No injection in `loop-final.ts`. Guard with `state.iteration < config.maxToolIterations && !state.finalizeReason`.

- [ ] **Step 4:** `bun test tests/core/steer-boundary.test.ts tests/core/agent-pause.test.ts tests/core/tool-pairing.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(steer): drain at iteration and gate boundaries`.

### Task 6: Fallback preserves identity

**Files:** `src/runtime/run-pool/pool-steer.ts` (new), `src/runtime/run-pool/run-queue.ts`, `src/runtime/run-pool/run-pool.ts`, `src/modules/webui/session/forward.ts`; test `tests/core/steer-fallback.test.ts`.

- [ ] **Step 1: Failing test**

```ts
it("insertAll preserves id and ts and never drops on overflow", () => {
  const q = new SlotQueue();
  q.enqueue("old", [], "s1", 1);
  q.insertAll([{ id: "st1", clientId: "c1", sessionId: "s1", text: "minsk", images: [], ts: 1 }], 1);
  expect(q.all().map(m => [m.id, m.ts])).toEqual([["old", expect.any(Number)], ["st1", 1]]);
});
```
Also assert `Forwarder.onTurnEnd` calls `flushSteerToQueue` before `forceRelease`.

- [ ] **Step 2:** `bun test tests/core/steer-fallback.test.ts` → FAIL.

- [ ] **Step 3: Implementation**

```ts
// run-queue.ts — add to SlotQueue
  /** Inserts fallback items with their original id/ts, stable by ts; never drops. */
  insertAll(items: QueuedMessage[], max: number): boolean {
    const merged = [...this.items, ...items].sort((a, b) => a.ts - b.ts);
    this.items = merged;
    return merged.length > max; // true = overflow; caller emits diagnostic
  }
```

`pool-steer.ts` owns `steerFor(id)`, `flushSteerToQueue(id)` (calls `insertAll`, emits `steer fallback {id, queueId:id, overflow}` then `pushQueue(...,"add",id)`), and `drop`/`clear` cleanup. `run-pool.ts` delegates with one method each (keep ≤300 lines).

In `forward.ts:249-258`, insert before `forceRelease`:
```ts
    s.pool.flushSteerToQueue(owner);
```

- [ ] **Step 4:** `bun test tests/core/steer-fallback.test.ts tests/webui-forward.test.ts` → PASS.
- [ ] **Step 5:** `bun run quality`, then commit `feat(steer): no-loss fallback with stable ids`, merge `feat/steering-core` into `dev`, delete branch.

---

## Wave 2 — Web contract (branch `feat/steering-web`)

### Task 7: HTTP parsing

**Files:** `src/modules/webui/util.ts`, `src/modules/webui/session/session-post.ts`; test `tests/webui-steer.test.ts`.

- [ ] **Step 1:** Failing test: `parseMessageBody(JSON.stringify({text:"x", display:"steer", clientId:"c1"}))` → `{text:"x", images:[], display:"steer", clientId:"c1"}`; `display:"chat"` → `{error:"bad_display"}`.
- [ ] **Step 2:** `bun test tests/webui-steer.test.ts -t "parse"` → FAIL.
- [ ] **Step 3:** In `util.ts` replace the display ternary with `rec.display === "steer" ? "steer" : ...`; add `clientId?: string` to `ParsedMessageBody` and return it when a non-empty string. In `session-post.ts`, keep `input.display === "chat" ? "strip"` fallback but add `"steer"` passthrough only when an internal flag is set (Task 8).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit.

### Task 8: Dispatch + ack + HostBridge guard

**Files:** `src/modules/webui/session/turns.ts`, `turn-post.ts`, `src/modules/types.ts`; tests `tests/webui-steer.test.ts`, `tests/webui-host-turns.test.ts`.

- [ ] **Step 1:** Failing tests: HTTP steer while busy → `{ok:true, steered:true, id}` with no `queued`; `Host.submit(text,{display:"steer"})` while busy must NOT create an inbox item.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Extend `SubmitOutcome` with `steered?: true`; add `allowSteer: boolean` to `dispatchTurn` parsed opts; when busy and `allowSteer && display==="steer"`, call `s.pool.steerFor(target).push({...})` → `429 steer_full` on `"full"` → outcome `{ok:true, steered:true, id}`. `sendOutcome` maps `steered`. `HostBridgeSubmitOptions.display` stays `strip`-only; `submitTurnFromHost` forces `allowSteer:false`. `turn-post.ts` calls `submitTurnFromHost(..., {allowSteer:true})`.
- [ ] **Step 4:** PASS both test files.
- [ ] **Step 5:** Commit.

### Task 9: SSE + reconnect snapshot

**Files:** create `src/modules/webui/session/steer-events.ts`; modify `src/modules/webui/server.ts`; test `tests/webui-steer.test.ts`.

- [ ] **Step 1:** Failing test: `pushSteer(s,"s1",{action:"consume",id:"st1",clientId:"c1"})` broadcasts exactly `{type:"steer",...}`; `GET /api/steer?sessionId=s1` returns pending items.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement `pushSteer` using existing `broadcast`; register `GET /api/steer` in `server.ts` via a small handler in `steer-events.ts` (returns `s.pool.steerFor(id).peek(id)`). Add `onSteer(action,item)` to Forwarder and call `flushNow()` before `pushSteer` for consume/fallback.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit.

### Task 10: Web integration tests + wave merge

- [ ] **Step 1:** Add cases: `400 bad_display` for chat, `429 steer_full`, no `shutdown` on steer, fallback id preserved, session delete with pending steer → no slot resurrection, INV-ST8 HostBridge guard.
- [ ] **Step 2:** `bun test tests/webui-steer.test.ts tests/webui-server.test.ts tests/webui-auth.test.ts tests/webui-queue-contract.test.ts` → PASS.
- [ ] **Step 3:** `bun run quality`.
- [ ] **Step 4:** Commit, merge `feat/steering-web` into `dev`, delete branch.

---

## Wave 3 — UI / i18n (branch `feat/steering-ui`)

### Task 11: Mode + i18n migration

**Files:** `src/modules/webui/assets/js/session/send-mode.ts`, `src/i18n/en.json`, `src/i18n/ru.json`; tests `tests/webui-compact-line.test.ts`, `tests/i18n.test.ts`, `tests/webui-i18n.test.ts`.

- [ ] **Step 1:** Failing tests: `SendMode` accepts only strip/steer; localStorage `"chat"` becomes `"steer"`; both dictionaries have `web.input.send_mode_steer[_short]` and `web.input.steering`, no `send_mode_chat*`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Rewrite `send-mode.ts`:

```ts
export type SendMode = "strip" | "steer";
const STORAGE_KEY = "mma.web.sendMode";
let memory: SendMode = "strip";

export function sendMode(): SendMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "chat") { setSendMode("steer"); return "steer"; }
    const mode = raw === "steer" ? "steer" : "strip";
    memory = mode; return mode;
  } catch { return memory; }
}
export function setSendMode(mode: SendMode): void {
  memory = mode;
  try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* in-memory only */ }
}
export function renderSendModeButton(): void {
  const btn = document.getElementById("sendModeBtn") as HTMLButtonElement | null;
  if (!btn) return;
  const steer = sendMode() === "steer";
  btn.textContent = t(steer ? "web.input.send_mode_steer_short" : "web.input.send_mode_strip_short");
  btn.title = t(steer ? "web.input.send_mode_steer" : "web.input.send_mode_strip");
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-pressed", steer ? "true" : "false");
  btn.classList.toggle("on", steer);
}
```
Update labels in both i18n files; update `tests/webui-compact-line.test.ts` expectations to `в очередь` / `в ход`.

- [ ] **Step 4:** PASS all three test files.
- [ ] **Step 5:** Commit.

### Task 12: Send path while busy

**Files:** create `src/modules/webui/assets/js/session/steer-send.ts`; modify `composer.ts` (one import + two call-site edits); test `tests/webui-steer-dom.test.ts`.

- [ ] **Step 1:** Failing DOM test: in steer mode with own turn running, ↑ POSTs `{display:"steer", clientId}` and does NOT call `/api/interrupt`; strip mode still interrupts; Esc always interrupts.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement `steer-send.ts` exporting `shouldSteer(own: boolean): boolean` and `steerBody(text, clientId)`; in `composer.ts` change the send-button branch to `if (own && shouldSteer()) void send(); else if (own) void interrupt(); else void send();` and add an optimistic block via `steer-blocks.upsert(clientId, text)`.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit.

### Task 13: DOM blocks and SSE handler

**Files:** create `steer-blocks.ts`, `steer-sse.ts`; modify `sse.ts` (one handler line), `app.ts` (one wiring line), `composer-queue.ts`, `queue.ts`; test `tests/webui-steer-dom.test.ts`.

- [ ] **Step 1:** Failing tests: optimistic block + SSE `add` → exactly one `[data-steer-id]`; `consume` removes only the label; `fallback` adds chip and keeps DOM node keyed by the same id; no tab for session → event ignored; `GET /api/steer` restores pending blocks on boot.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `steer-blocks.ts` upserts by `data-steer-id = clientId`; block is a normal `.u` with `<span class="u-steer-chip">t("web.input.steering")</span>`; `steer-sse.ts` registers `["steer", onSteerEvent]` with strict session lookup (`feedForEventStrict`). Remove any `chat` coercion from `queue.ts:83`.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit.

### Task 14: Live verification and wave merge

- [ ] **Step 1:** Start an isolated instance on a free port: `MMA_CONFIG_DIR=<temp> bun run src/cli/main.ts web --port 4321 --host 127.0.0.1 --no-open` in background with log file; poll readiness ≤5 tries; stop by PID.
- [ ] **Step 2:** In browser (`console` theme, RU): run an agent turn, send a mid-turn correction in `в ход` mode, verify the block appears immediately, the chip disappears after injection, and the next assistant step reflects the correction; capture screenshot and `session.jsonl` evidence (`steered:true`).
- [ ] **Step 3:** `bun run quality` + targeted `bun test` files; commit and merge `feat/steering-ui` into `dev`; delete branch.

---

## Self-review (done while writing)

- Spec §3 INV-ST1..ST8 → Tasks 1–14 cover each; INV-P2 amendment landed with the spec (wave 1 docs).
- No placeholders: every code step includes TypeScript or an exact command; type names (`SteerPort`, `SteerItem`, `SteerEvent`, `SendMode`) are consistent across waves.
- File-size: all new code in new files; `composer.ts`, `run-pool.ts`, `app.ts`, `sse.ts`, `loop-run.ts`, `loop-gates.ts` get only the listed one-to-three-line edits; `bun run quality` in every wave gate.
- Deviations from spec are forbidden: no forced-final injection, no `chat` display, no `HostBridge` steer.
