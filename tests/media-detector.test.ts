// Детектор системной музыки: события только при реальном изменении состояния.
import { describe, it, expect } from "vitest";
import { shouldEmit, debounce } from "../src/modules/media/detector.js";

describe("media detector", () => {
  it("emits on playing change", () => {
    expect(shouldEmit({ playing: true, source: "mpris" }, { playing: false, source: "mpris" })).toBe(true);
  });
  it("skips identical snapshots", () => {
    const a = { playing: true, source: "mpris" as const, title: "A" };
    expect(shouldEmit(a, { ...a })).toBe(false);
  });
  it("emits on metadata change while playing", () => {
    expect(shouldEmit({ playing: true, source: "mpris", title: "B" }, { playing: true, source: "mpris", title: "A" })).toBe(true);
  });
  it("debounces rapid pause/play", () => {
    const first = { playing: true, source: "mpris" as const };
    expect(debounce(first, null, 1000, 0)).toEqual(first);
    expect(debounce({ playing: false, source: "mpris" }, first, 1050, 1000)).toEqual(first);
    expect(debounce({ playing: false, source: "mpris" }, first, 1200, 1000)).toEqual({ playing: false, source: "mpris" });
  });
});
