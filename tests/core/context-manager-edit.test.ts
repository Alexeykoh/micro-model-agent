import { describe, expect, it } from "vitest";
import { ContextManager } from "../../src/core/context/manager";
import type { Message } from "../../src/core/context/manager";

/** 20 сообщений с предсказуемым объёмом + system; ход начат до system. */
function makeManager(count = 20): ContextManager {
  const cm = new ContextManager(32768);
  cm.beginTurn();
  cm.updateSystemPrompt("system prompt");
  for (let i = 0; i < count; i++) {
    cm.addMessage({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `message ${i} ${"x".repeat(120)}`,
    });
  }
  return cm;
}

function seqAt(cm: ContextManager, index: number): number {
  return cm.seqOf(cm.getActiveHistory()[index]!);
}

const DROP = { conclusion: "dead end, learned X", protectTail: 6 };

describe("ContextManager edit API (experimental context editing)", () => {
  it("drops a middle range and leaves a placeholder with a handle", () => {
    const cm = makeManager();
    const before = cm.getActiveHistory().length;
    const from = seqAt(cm, 2);
    const to = seqAt(cm, 4);
    const result = cm.editing.drop(from, to, DROP);
    expect(result.ok).toBe(true);
    expect(result.dropped).toBe(3);
    expect(result.handle).toMatch(/^h\d+$/);
    const history = cm.getActiveHistory();
    expect(history.length).toBe(before - 2);
    expect(String(history[2]!.content)).toContain(`ctx:${result.handle}`);
    expect(String(history[2]!.content)).toContain("dead end, learned X");
  });

  it("restores the dropped range in place and keeps seq numbers", () => {
    const cm = makeManager();
    const original = cm.getActiveHistory().slice(2, 5);
    const seqs = original.map((m) => cm.seqOf(m));
    const result = cm.editing.drop(seqAt(cm, 2), seqAt(cm, 4), DROP);
    expect(cm.editing.restore(result.handle!)).toBe(3);
    const restored = cm.getActiveHistory().slice(2, 5);
    expect(restored.map((m: Message) => cm.seqOf(m))).toEqual(seqs);
    expect(cm.editing.droppedCount).toBe(0);
  });

  it("refuses a range that touches the protected tail", () => {
    const cm = makeManager();
    const history = cm.getActiveHistory();
    const from = cm.seqOf(history[history.length - 3]!);
    const result = cm.editing.drop(from, from, DROP);
    expect(result.ok).toBe(false);
  });

  it("refuses to drop the current turn task (first user message)", () => {
    const cm = makeManager();
    const taskSeq = seqAt(cm, 1);
    const result = cm.editing.drop(taskSeq, taskSeq, DROP);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("protected");
  });

  it("refuses to drop the system prompt", () => {
    const cm = makeManager();
    const systemSeq = seqAt(cm, 0);
    const result = cm.editing.drop(systemSeq, systemSeq, DROP);
    expect(result.ok).toBe(false);
  });

  it("refuses a range larger than 40% of the context", () => {
    const cm = new ContextManager(32768);
    cm.beginTurn();
    cm.updateSystemPrompt("system prompt");
    cm.addMessage({ role: "user", content: "task" });
    for (let i = 0; i < 4; i++) cm.addMessage({ role: "assistant", content: `huge ${i} ${"y".repeat(4000)}` });
    for (let i = 0; i < 6; i++) cm.addMessage({ role: "assistant", content: `small ${i}` });
    const from = seqAt(cm, 2);
    const to = seqAt(cm, 4);
    const result = cm.editing.drop(from, to, DROP);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/max is 40%/);
  });

  it("refuses an empty conclusion", () => {
    const cm = makeManager();
    const result = cm.editing.drop(seqAt(cm, 2), seqAt(cm, 3), { ...DROP, conclusion: "  " });
    expect(result.ok).toBe(false);
  });

  it("pin protects a range from drop; unpin allows it again", () => {
    const cm = makeManager();
    const from = seqAt(cm, 2);
    const to = seqAt(cm, 3);
    expect(cm.editing.pin(from, to)).toBe(2);
    const refused = cm.editing.drop(from, to, DROP);
    expect(refused.ok).toBe(false);
    expect(cm.editing.unpin(from, to)).toBe(2);
    expect(cm.editing.drop(from, to, DROP).ok).toBe(true);
  });

  it("refuses to drop the in-flight assistant(tool_calls) tail", () => {
    const cm = new ContextManager(32768);
    cm.beginTurn();
    cm.addMessage({ role: "user", content: "task" });
    for (let i = 0; i < 12; i++) cm.addMessage({ role: "assistant", content: `a${i}` });
    cm.addMessage({
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call-1", type: "function", function: { name: "context", arguments: "{}" } }],
    });
    const history = cm.getActiveHistory();
    const callSeq = cm.seqOf(history[history.length - 1]!);
    const result = cm.editing.drop(callSeq, callSeq, { ...DROP, activeCallId: "call-1" });
    expect(result.ok).toBe(false);
  });

  it("clears dropped/pinned state on clear()", () => {
    const cm = makeManager();
    cm.editing.pin(seqAt(cm, 2), seqAt(cm, 2));
    cm.editing.drop(seqAt(cm, 3), seqAt(cm, 3), DROP);
    cm.clear();
    expect(cm.editing.droppedCount).toBe(0);
    expect(cm.editing.pinnedCount).toBe(0);
  });
});
