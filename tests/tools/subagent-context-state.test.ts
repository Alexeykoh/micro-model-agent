// Контекст субагента как событие прогона: пробер, троттлинг, финал, fail-open.
import { describe, it, expect, vi, afterEach } from "vitest";
import { CONTEXT_EMIT_MS, createSubagentObserver } from "../../src/tools/subagent-observer";
import { resetSubagentRegistry } from "../../src/tools/subagent-registry";
import type { SubagentRunEvent } from "../../src/tools/subagent-runs";
import type { ToolContext } from "../../src/tools/types";

afterEach(() => {
  vi.useRealTimers();
  resetSubagentRegistry();
});

function make(used = 1000, limit = 32000) {
  const events: SubagentRunEvent[] = [];
  const state = { used, limit, compactionCount: 0 };
  const source = {
    getSnapshot: () => ({
      tokens: state.used,
      budget: { history: state.limit },
      compactionCount: state.compactionCount,
    }),
  };
  const ctx = {
    sessionId: "ses_ctx",
    subagentRuns: { emit: (ev: SubagentRunEvent) => events.push(ev) },
  } as unknown as ToolContext;
  const observer = createSubagentObserver(ctx, { task: "t", depth: 1, contextSource: source });
  return { events, state, observer };
}

describe("subagent context events", () => {
  it("emits used/limit on start", () => {
    const { events, observer } = make(4096, 32000);
    observer.start();
    const ctxEvents = events.filter((e) => e.kind === "context");
    expect(ctxEvents).toHaveLength(1);
    if (ctxEvents[0].kind !== "context") throw new Error("no context");
    expect(ctxEvents[0].used).toBe(4096);
    expect(ctxEvents[0].limit).toBe(32000);
    expect(ctxEvents[0].runId).toBe(observer.runId);
  });

  it("throttles: a changed value inside the window waits for the next one", () => {
    vi.useFakeTimers();
    const { events, state, observer } = make(1000, 32000);
    observer.start();
    state.used = 2000;
    observer.callbacks.onPhase("thinking");
    expect(events.filter((e) => e.kind === "context")).toHaveLength(1);

    vi.advanceTimersByTime(CONTEXT_EMIT_MS + 1);
    observer.callbacks.onPhase("thinking");
    const ctxEvents = events.filter((e) => e.kind === "context");
    expect(ctxEvents).toHaveLength(2);
    if (ctxEvents[1].kind !== "context") throw new Error("no context");
    expect(ctxEvents[1].used).toBe(2000);
  });

  it("stays silent when the value did not change", () => {
    vi.useFakeTimers();
    const { events, observer } = make(500, 32000);
    observer.start();
    vi.advanceTimersByTime(CONTEXT_EMIT_MS + 1);
    observer.callbacks.onPhase("thinking");
    expect(events.filter((e) => e.kind === "context")).toHaveLength(1);
  });

  it("puts the final snapshot into end.context", () => {
    const { events, state, observer } = make(1000, 32000);
    observer.start();
    state.used = 12000;
    state.compactionCount = 1;
    observer.finish("done", 2, "answer");
    const end = events.find((e) => e.kind === "end");
    if (end?.kind !== "end") throw new Error("no end");
    expect(end.context).toEqual({ used: 12000, limit: 32000, compactionCount: 1 });
  });

  it("is fail-open: a broken source yields no context and no crash", () => {
    const events: SubagentRunEvent[] = [];
    const ctx = {
      sessionId: "ses_ctx",
      subagentRuns: { emit: (ev: SubagentRunEvent) => events.push(ev) },
    } as unknown as ToolContext;
    const observer = createSubagentObserver(ctx, {
      task: "t",
      depth: 1,
      contextSource: {
        getSnapshot: () => {
          throw new Error("manager down");
        },
      },
    });
    expect(() => observer.start()).not.toThrow();
    expect(() => observer.finish("done", 1, "ok")).not.toThrow();
    expect(events.filter((e) => e.kind === "context")).toHaveLength(0);
    const end = events.find((e) => e.kind === "end");
    if (end?.kind !== "end") throw new Error("no end");
    expect(end.context).toBeUndefined();
  });
});
