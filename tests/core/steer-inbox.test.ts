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
