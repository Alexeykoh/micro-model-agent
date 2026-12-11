// W5 волна 2: контекст субагента доезжает до REST-снапшота и терминала.
import { describe, it, expect } from "vitest";
import { SubagentRunStore } from "../../src/runtime/subagent-runs";
import { footerTail } from "../../src/ui/renderer-format";

describe("SubagentRunStore: контекст прогона", () => {
  it("сохраняет context-событие и отдаёт его в снапшоте", () => {
    const store = new SubagentRunStore();
    const sink = store.sink(() => {});
    sink.emit({
      kind: "start",
      runId: "r1",
      parentSessionId: "s1",
      depth: 1,
      task: "t",
      at: 1000,
    });
    sink.emit({ kind: "context", runId: "r1", at: 1100, used: 4096, limit: 32000, compactionCount: 1 });
    const snap = store.get("s1", "r1");
    expect(snap?.context).toEqual({ used: 4096, limit: 32000, compactionCount: 1 });
    expect(snap?.events.some((e) => e.kind === "context")).toBe(true);
  });

  it("end.context перекрывает последний замер", () => {
    const store = new SubagentRunStore();
    const sink = store.sink(() => {});
    sink.emit({ kind: "start", runId: "r2", parentSessionId: "s1", depth: 1, task: "t", at: 1000 });
    sink.emit({ kind: "context", runId: "r2", at: 1100, used: 100, limit: 32000 });
    sink.emit({
      kind: "end",
      runId: "r2",
      status: "done",
      iterations: 1,
      durationMs: 500,
      context: { used: 200, limit: 32000 },
    });
    expect(store.get("s1", "r2")?.context).toEqual({ used: 200, limit: 32000 });
  });
});

describe("терминальный футер", () => {
  it("показывает абсолютный subctx отдельно от дельты", () => {
    const tail = footerTail("◇", 120, 300, undefined, { used: 4096, limit: 32000 });
    expect(tail).toContain("ctx");
    expect(tail).toContain("+300");
    expect(tail).toContain("4096/32000");
  });
});
