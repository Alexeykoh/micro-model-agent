/**
 * Аудит ядра 2026-12-11 (High): hard-drop при `keep < len <= keep*2` не должен
 * мутировать историю. Раньше `head` был пуст, но всё равно добавлялся
 * `[Compressed: 0 …]`, рос `compactionCount` и история переписывалась.
 */
import { describe, it, expect } from "bun:test";
import { hardDropOldest } from "../../src/core/context/manager-compaction-stages";
import { createContextState, type ContextState } from "../../src/core/context/manager-state";

function seeded(nonSystem: number): ContextState {
  const state = createContextState(32768);
  state.messages.push({ role: "system", content: "sys" });
  for (let i = 0; i < nonSystem; i++) {
    state.messages.push({ role: "user", content: `turn ${i}` });
  }
  return state;
}

function contents(state: ContextState): string[] {
  return state.messages.map((m) => (typeof m.content === "string" ? m.content : ""));
}

describe("hardDropOldest: no-op without actual drop", () => {
  it("returns null and leaves history untouched when len <= keep*2", () => {
    const state = seeded(4);
    const historyBefore = contents(state);

    const result = hardDropOldest(state, 2);

    expect(result).toBeNull();
    expect(state.compactionCount).toBe(0);
    expect(contents(state)).toEqual(historyBefore);
    expect(contents(state).some((text) => text.includes("[Compressed: 0"))).toBe(false);
  });

  it("returns null exactly at len == keep*2", () => {
    const state = seeded(2);
    expect(hardDropOldest(state, 1)).toBeNull();
    expect(state.compactionCount).toBe(0);
  });

  it("still hard-drops when there is something to drop", () => {
    const state = seeded(5);
    const result = hardDropOldest(state, 2);
    expect(result).not.toBeNull();
    expect(result?.removedTurns).toBe(1);
    expect(state.compactionCount).toBe(1);
    expect(contents(state).some((text) => text.includes("[Compressed: 1"))).toBe(true);
  });
});
