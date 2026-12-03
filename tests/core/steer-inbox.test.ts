import { describe, it, expect } from "vitest";
import { SteerInbox } from "../../src/runtime/run-pool/steer-inbox";

const BASE_TS = Date.parse("2026-01-01");
const MB = 1024 * 1024;
const item = (id: string, bytes = 10, ts = BASE_TS) => ({
  id, clientId: id, sessionId: "s1", text: "x".repeat(bytes),
  images: [], ts,
});

describe("SteerInbox", () => {
  it("takes atomically, FIFO by ts, and ignores a second take", () => {
    const box = new SteerInbox();
    box.push(item("b", 20, 2)); box.push(item("a", 1, 1));
    expect(box.take("s1").map(i => i.id)).toEqual(["a", "b"]);
    expect(box.take("s1")).toEqual([]);
    expect(box.peek("s1")).toEqual([]);
  });

  it("caps at 5 items and 20 MB", () => {
    const box = new SteerInbox(5, 20 * MB);
    for (let i = 0; i < 6; i++) expect(box.push(item(String(i)))).toBe(i < 5 ? "ok" : "full");
    const big = { ...item("big"), images: [`data:image/png;base64,${"x".repeat(21 * MB)}`] };
    expect(new SteerInbox().push(big)).toBe("full");
  });

  it("rejects a push when the aggregate byte cap is exceeded", () => {
    const first = item("first", 11 * MB);
    const second = item("second", 11 * MB);
    const box = new SteerInbox(5, 20 * MB);
    expect(box.push(first)).toBe("ok");
    expect(box.push(second)).toBe("full");
    expect(new SteerInbox(5, 20 * MB).push(first)).toBe("ok");
    expect(new SteerInbox(5, 20 * MB).push(second)).toBe("ok");
  });

  it("leaves the queue unchanged when a push is full", () => {
    const byItems = new SteerInbox(1, 20 * MB);
    expect(byItems.push(item("a"))).toBe("ok");
    const before = byItems.peek("s1");
    expect(byItems.push(item("b"))).toBe("full");
    expect(byItems.peek("s1")).toEqual(before);
    expect(byItems.peek("s1").map(i => i.text)).toEqual([before[0]!.text]);

    const byBytes = new SteerInbox(5, 10);
    expect(byBytes.push(item("a", 5))).toBe("ok");
    const beforeBytes = byBytes.peek("s1");
    expect(byBytes.push(item("b", 6))).toBe("full");
    expect(byBytes.peek("s1")).toEqual(beforeBytes);
  });

  it("release restores an item even when the queue is full (no loss)", () => {
    const box = new SteerInbox(2, 20 * MB);
    box.push(item("a", 10, 1)); box.push(item("b", 10, 2));
    expect(box.take("s1").map(i => i.id)).toEqual(["a", "b"]);
    expect(box.push(item("c", 10, 3))).toBe("ok");
    expect(box.push(item("d", 10, 4))).toBe("ok");
    box.release("a");
    expect(box.peek("s1").map(i => i.id)).toEqual(["a", "c", "d"]);
    expect(box.push(item("e", 10, 5))).toBe("full");
  });

  it("release returns an item to the head in ts order", () => {
    const box = new SteerInbox();
    box.push(item("old", 10, 1)); box.push(item("new", 10, 5));
    const taken = box.take("s1");
    expect(box.push(item("newer", 10, 10))).toBe("ok");
    box.release("old");
    expect(box.peek("s1").map(i => i.id)).toEqual(["old", "newer"]);
    box.release(taken[1]!.id);
    expect(box.peek("s1").map(i => i.id)).toEqual(["old", "new", "newer"]);
    expect(box.take("s1").map(i => i.id)).toEqual(["old", "new", "newer"]);
  });

  it("confirm is idempotent and prevents a later release", () => {
    const box = new SteerInbox();
    box.push(item("a"));
    expect(box.take("s1").map(i => i.id)).toEqual(["a"]);
    box.confirm("a");
    box.confirm("a");
    box.release("a");
    expect(box.peek("s1")).toEqual([]);
  });

  it("clear removes queued and claimed items for one session only", () => {
    const box = new SteerInbox();
    box.push(item("q1"));
    box.push({ ...item("q2"), sessionId: "s2" });
    expect(box.take("s1").map(i => i.id)).toEqual(["q1"]);
    box.clear("s1");
    expect(box.peek("s1")).toEqual([]);
    box.release("q1");
    expect(box.peek("s1")).toEqual([]);
    expect(box.peek("s2").map(i => i.id)).toEqual(["q2"]);
    expect(box.take("s2").map(i => i.id)).toEqual(["q2"]);
  });

  it("never drains another session", () => {
    const box = new SteerInbox();
    box.push({ ...item("x"), sessionId: "s2" });
    expect(box.take("s1")).toEqual([]);
  });
});
