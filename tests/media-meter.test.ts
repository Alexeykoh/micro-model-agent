// Оценка размера и сильной доли по акцентам ударов.
import { describe, it, expect } from "vitest";
import { MIN_METER_BEATS, estimateMeter } from "../src/modules/media/meter.js";

/** Повторяет паттерн акцентов до нужной длины. */
function pattern(accents: number[], beats: number): number[] {
  return Array.from({ length: beats }, (_, i) => accents[i % accents.length]);
}

describe("meter: strong beat", () => {
  it("finds the first beat of a 4/4 bar", () => {
    const accent = pattern([3, 1, 2, 1], 16);
    const meter = estimateMeter(accent, accent);
    expect(meter.beatsPerBar).toBe(4);
    expect(meter.offset).toBe(0);
    expect(meter.confidence).toBeGreaterThan(0.25);
  });

  it("finds a waltz (3/4)", () => {
    const accent = pattern([3, 1, 1], 15);
    const meter = estimateMeter(accent, accent);
    expect(meter.beatsPerBar).toBe(3);
    expect(meter.offset).toBe(0);
  });

  it("finds a duple bar (2/4)", () => {
    const accent = pattern([3, 1], 16);
    const meter = estimateMeter(accent, accent);
    expect(meter.beatsPerBar).toBe(2);
    expect(meter.offset).toBe(0);
  });

  it("finds a non-zero bar phase", () => {
    // Сильная доля — вторая: паттерн сдвинут на один удар.
    const accent = pattern([1, 3, 1, 1], 16);
    const meter = estimateMeter(accent, accent);
    expect(meter.beatsPerBar).toBe(4);
    expect(meter.offset).toBe(1);
  });

  it("prefers bass accents over the full-band mix", () => {
    // По полному потоку все доли равны, по бочке сильная — первая.
    const accent = pattern([1, 1, 1, 1], 16);
    const bass = pattern([3, 1, 1, 1], 16);
    const meter = estimateMeter(accent, bass);
    expect(meter.beatsPerBar).toBe(4);
    expect(meter.offset).toBe(0);
  });
});

describe("meter: honest fallback", () => {
  it("does not search with fewer than eight beats", () => {
    const meter = estimateMeter([3, 1, 2, 1, 3, 1], [3, 1, 2, 1, 3, 1]);
    expect(MIN_METER_BEATS).toBe(8);
    expect(meter.confidence).toBe(0);
    expect(meter.beatsPerBar).toBe(4);
  });

  it("reports no confidence on flat accents", () => {
    const flat = new Array(16).fill(1);
    const meter = estimateMeter(flat, flat);
    expect(meter.confidence).toBe(0);
    expect(meter.beatsPerBar).toBe(4);
  });
});
