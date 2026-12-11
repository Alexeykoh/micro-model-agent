import { describe, expect, it } from "bun:test";
import { deepMerge } from "../../src/config/utils";

describe("deepMerge safety", () => {
  it("never traverses __proto__/constructor/prototype from the source", () => {
    const dirty = JSON.parse(
      '{"safe": 1, "__proto__": {"polluted": true}, "constructor": {"prototype": {"x": 1}}, "nested": {"__proto__": {"polluted": true}, "ok": true}}',
    ) as Record<string, unknown>;
    const merged = deepMerge({}, dirty) as Record<string, unknown>;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(merged.safe).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(merged, "__proto__")).toBe(false);
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect((merged.nested as Record<string, unknown>).ok).toBe(true);
    expect(Object.getPrototypeOf(merged.nested)).toBe(Object.prototype);
  });

  it("keeps regular nested values and plain replacement semantics", () => {
    const merged = deepMerge(
      { a: { b: 1, c: 2 }, list: [1] },
      { a: { b: 3 }, list: [2, 3] },
    );
    expect(merged).toEqual({ a: { b: 3, c: 2 }, list: [2, 3] });
  });
});
