import { describe, it, expect } from "vitest";
import { EvidenceStore, makeHandle } from "../../src/modules/evidence/store";
import { buildEvidenceIndex } from "../../src/modules/evidence/index";

function indexFor(hash: string) {
  return buildEvidenceIndex("https://shop.example", "Цена: 749,99 BYN", hash);
}

describe("makeHandle", () => {
  it("is opaque: no path, traversal or file extension", () => {
    for (const hash of ["abc/../x.txt", "../../etc/passwd", "deadbeef.png", "x/y/z"]) {
      const handle = makeHandle(hash);
      expect(handle.startsWith("ev:web:")).toBe(true);
      expect(handle).not.toContain("/");
      expect(handle).not.toContain("..");
      expect(handle).not.toContain(".txt");
      expect(handle).not.toContain(".png");
    }
  });

  it("is deterministic for the same hash", () => {
    expect(makeHandle("deadbeefcafe")).toBe(makeHandle("deadbeefcafe"));
    expect(makeHandle("deadbeefcafe")).not.toBe(makeHandle("deadbeefcaff"));
  });
});

describe("EvidenceStore", () => {
  it("resolves only inside the owning session", () => {
    const store = new EvidenceStore();
    const index = indexFor("session-handle-1");
    store.ingest(index, "s1");
    expect(store.resolve(index.handle, "s1")?.handle).toBe(index.handle);
    expect(store.resolve(index.handle, "s2")).toBeNull();
    expect(store.resolve("ev:web:missing", "s1")).toBeNull();
  });

  it("caps entries at 200 and evicts the oldest", () => {
    const store = new EvidenceStore();
    for (let i = 0; i < 205; i++) store.ingest(indexFor(`hash-${i}`), "s1");
    expect(store.size()).toBe(200);
    const first = indexFor("hash-0");
    expect(store.resolve(first.handle, "s1")).toBeNull();
    expect(store.resolve(indexFor("hash-204").handle, "s1")).not.toBeNull();
  });

  it("expires entries by TTL without timers", () => {
    const store = new EvidenceStore({ ttlMs: 0 });
    const index = indexFor("ttl-hash");
    store.ingest(index, "s1");
    expect(store.resolve(index.handle, "s1")).toBeNull();
  });

  it("clears all sessions on teardown", () => {
    const store = new EvidenceStore();
    store.ingest(indexFor("clear-1"), "s1");
    store.ingest(indexFor("clear-2"), "s2");
    store.clear();
    expect(store.size()).toBe(0);
    expect(store.resolve(indexFor("clear-1").handle, "s1")).toBeNull();
  });
});
