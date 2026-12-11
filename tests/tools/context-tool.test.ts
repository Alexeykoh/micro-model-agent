import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ContextManager } from "../../src/core/context/manager";
import { DEFAULTS } from "../../src/config/defaults";
import { contextTool } from "../../src/tools/context";
import type { ToolContext } from "../../src/tools/types";

const dirs: string[] = [];

function makeCtx() {
  const baseDir = mkdtempSync(join(tmpdir(), "mma-context-tool-"));
  dirs.push(baseDir);
  const cm = new ContextManager(32768);
  cm.beginTurn();
  cm.updateSystemPrompt("system prompt");
  const logs: string[] = [];
  const ctx = {
    config: {
      ...DEFAULTS,
      experimental: { contextEditing: true },
    },
    baseDir,
    logger: { debug() {}, warn() {}, info() {}, error() {}, diagnostic() {} },
    contextManager: cm,
    sessionLog: {
      plan() {},
      directive() {},
      contextEdit: (event: string, detail: string) => logs.push(`${event}:${detail}`),
    },
  } as unknown as ToolContext;
  return { ctx, cm, logs, baseDir };
}

function task(role: "user" | "assistant" | "tool", content: string, extra?: Record<string, unknown>) {
  return { role, content, ...extra } as never;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("context tool", () => {
  it("is experimental, not alwaysOn, and declares security", () => {
    expect(contextTool.name).toBe("context");
    expect(contextTool.description.startsWith("[EXPERIMENTAL]")).toBe(true);
    expect(contextTool.alwaysOn).toBeUndefined();
    expect(contextTool.security).toEqual({ caps: [] });
  });

  it("stats reports the breakdown and logs the operation", async () => {
    const { ctx, logs } = makeCtx();
    const result = await contextTool.handler(ctx, { op: "stats" });
    expect(result.success).toBe(true);
    expect(result.output).toContain("context ");
    expect(result.data?.window).toBe(32768);
    expect(logs.some((l) => l.startsWith("stats:"))).toBe(true);
  });

  it("compact returns a no-op message on a tiny history", async () => {
    const { ctx } = makeCtx();
    const result = await contextTool.handler(ctx, { op: "compact" });
    expect(result.success).toBe(true);
    expect(result.output).toContain("nothing to compact");
  });

  it("compact compresses a long history and saves focus", async () => {
    const { ctx, cm } = makeCtx();
    for (let i = 0; i < 30; i++) cm.addMessage(task(i % 2 === 0 ? "user" : "assistant", `m${i} ${"x".repeat(200)}`));
    const result = await contextTool.handler(ctx, { op: "compact", focus: "keep decisions" });
    expect(result.success).toBe(true);
    expect(result.data?.focusSaved).toBe(true);
    expect(cm.standingDirectives.get("context_focus")).toBe("keep decisions");
  });

  it("forget_tools prunes old raw results and keeps recent ones", async () => {
    const { ctx, cm } = makeCtx();
    cm.addMessage(task("user", "task"));
    for (let i = 0; i < 10; i++) {
      cm.addMessage(task("assistant", "", {
        tool_calls: [{ id: `c${i}`, type: "function", function: { name: "read_file", arguments: "{}" } }],
      }));
      cm.addMessage(task("tool", `result ${i} ${"z".repeat(400)}`, { tool_call_id: `c${i}`, name: "read_file" }));
    }
    for (let i = 0; i < 6; i++) cm.addMessage(task("assistant", `tail ${i}`));
    const result = await contextTool.handler(ctx, { op: "forget_tools", keep: 1 });
    expect(result.success).toBe(true);
    expect(Number(result.data?.dropped)).toBeGreaterThan(0);
    expect(result.output).toContain("dropped");
  });

  it("note replaces, appends and deletes a board section", async () => {
    const { ctx } = makeCtx();
    const replaced = await contextTool.handler(ctx, { op: "note", block: "task", text: "ship it" });
    expect(replaced.success).toBe(true);
    const appended = await contextTool.handler(ctx, {
      op: "note", block: "task", noteOp: "append", text: "no regressions",
    });
    expect(appended.output).toContain("no regressions");
    const deleted = await contextTool.handler(ctx, { op: "note", block: "task", noteOp: "delete" });
    expect(deleted.success).toBe(true);
    expect(deleted.output).toContain("cleared");
  });

  it("note rejects unknown blocks and empty text", async () => {
    const { ctx } = makeCtx();
    expect((await contextTool.handler(ctx, { op: "note", block: "nope", text: "x" })).success).toBe(false);
    expect((await contextTool.handler(ctx, { op: "note", block: "task", text: "  " })).success).toBe(false);
  });

  it("drop refuses the protected tail and succeeds on the middle", async () => {
    const { ctx, cm } = makeCtx();
    for (let i = 0; i < 20; i++) cm.addMessage(task(i % 2 === 0 ? "user" : "assistant", `m${i} ${"x".repeat(80)}`));
    const history = cm.getActiveHistory();
    const tailSeq = cm.seqOf(history[history.length - 1]!);
    const refused = await contextTool.handler(ctx, {
      op: "drop", fromSeq: tailSeq, toSeq: tailSeq, conclusion: "x",
    });
    expect(refused.success).toBe(false);
    const fromSeq = cm.seqOf(history[2]!);
    const toSeq = cm.seqOf(history[3]!);
    const dropped = await contextTool.handler(ctx, {
      op: "drop", fromSeq, toSeq, conclusion: "tried X, needs Y",
    });
    expect(dropped.success).toBe(true);
    const handle = String(dropped.data?.handle);
    const restored = await contextTool.handler(ctx, { op: "expand", handle });
    expect(restored.success).toBe(true);
  });

  it("pin blocks drop until unpin", async () => {
    const { ctx, cm } = makeCtx();
    for (let i = 0; i < 20; i++) cm.addMessage(task(i % 2 === 0 ? "user" : "assistant", `m${i} ${"x".repeat(80)}`));
    const history = cm.getActiveHistory();
    const fromSeq = cm.seqOf(history[2]!);
    const toSeq = cm.seqOf(history[2]!);
    await contextTool.handler(ctx, { op: "pin", fromSeq, toSeq });
    const refused = await contextTool.handler(ctx, { op: "drop", fromSeq, toSeq, conclusion: "x" });
    expect(refused.success).toBe(false);
    await contextTool.handler(ctx, { op: "pin", fromSeq, toSeq, on: false });
    expect((await contextTool.handler(ctx, { op: "drop", fromSeq, toSeq, conclusion: "x" })).success).toBe(true);
  });

  it("playbook adds, dedupes, updates counters and deletes", async () => {
    const { ctx } = makeCtx();
    const added = await contextTool.handler(ctx, {
      op: "playbook", playbookOp: "add", section: "build", text: "use bun test, not vitest",
    });
    expect(added.success).toBe(true);
    const id = String((added.data?.item as { id: string } | undefined)?.id);

    const deduped = await contextTool.handler(ctx, {
      op: "playbook", playbookOp: "add", section: "build", text: "  USE bun   test, not vitest ",
    });
    expect(deduped.data?.deduped).toBe(true);

    const bumped = await contextTool.handler(ctx, {
      op: "playbook", playbookOp: "update", id, counter: "harmful",
    });
    expect(bumped.success).toBe(true);
    expect((bumped.data?.item as { harmful: number } | undefined)?.harmful).toBe(1);

    const list = await contextTool.handler(ctx, { op: "playbook", playbookOp: "list" });
    expect(list.output).toContain(id);

    const removed = await contextTool.handler(ctx, { op: "playbook", playbookOp: "delete", id });
    expect(removed.success).toBe(true);
  });

  it("disables mutating ops after two edits with less than 2% reduction", async () => {
    const { ctx } = makeCtx();
    // Крошечная история: compact — no-op, сокращение 0%.
    expect((await contextTool.handler(ctx, { op: "compact" })).success).toBe(true);
    expect((await contextTool.handler(ctx, { op: "compact" })).success).toBe(true);
    const third = await contextTool.handler(ctx, { op: "compact" });
    expect(third.success).toBe(false);
    expect(third.output).toContain("disabled for the rest of this turn");
    // Read-only остаётся доступен.
    expect((await contextTool.handler(ctx, { op: "stats" })).success).toBe(true);
  });

  it("rejects unknown operations without side effects", async () => {
    const { ctx, logs } = makeCtx();
    const result = await contextTool.handler(ctx, { op: "rewrite_everything" });
    expect(result.success).toBe(false);
    expect(result.output).toContain("op must be one of");
    expect(logs).toHaveLength(0);
  });
});
