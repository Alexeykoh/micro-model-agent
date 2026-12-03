import { describe, it, expect } from "vitest";
import {
  createBoard,
  findMatches,
  findValidMoves,
  isAdjacent,
} from "../src/modules/webui/assets/js/games/match3/logic/board.ts";
import { idx, SIZE, type Tile } from "../src/modules/webui/assets/js/games/match3/logic/types.ts";

export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const blocked = (): Tile[] =>
  Array.from({ length: SIZE * SIZE }, () => ({ id: "bulb" as const, special: "color" as const }));

describe("match3 board", () => {
  it("starts without matches and with at least one move", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const b = createBoard(seeded(seed));
      expect(b).toHaveLength(SIZE * SIZE);
      expect(findMatches(b)).toHaveLength(0);
      expect(findValidMoves(b).length).toBeGreaterThan(0);
    }
  });

  it("detects horizontal, vertical and merged L/T groups", () => {
    const b = blocked();
    for (let c = 0; c < SIZE; c++) b[idx(3, c)] = { id: "gear", special: "none" };
    for (let r = 0; r < SIZE; r++) b[idx(r, 3)] = { id: "gear", special: "none" };
    const groups = findMatches(b);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.cells).toHaveLength(13); // 7 + 7 - 1 shared cell
    expect(groups[0]?.h).toBe(1);
    expect(groups[0]?.v).toBe(1);
    expect(groups[0]?.corner).toEqual({ r: 3, c: 3 });
  });

  it("accepts only adjacent orthogonal swaps", () => {
    expect(isAdjacent({ r: 2, c: 2 }, { r: 2, c: 3 })).toBe(true);
    expect(isAdjacent({ r: 2, c: 2 }, { r: 3, c: 2 })).toBe(true);
    expect(isAdjacent({ r: 2, c: 2 }, { r: 3, c: 3 })).toBe(false);
    expect(isAdjacent({ r: 2, c: 2 }, { r: 2, c: 4 })).toBe(false);
  });

  it("ignores colour bombs when scanning for matches", () => {
    const b = createBoard(seeded(11));
    for (let c = 0; c < 3; c++) b[idx(0, c)] = { id: "star", special: "color" };
    expect(findMatches(b)).toHaveLength(0);
  });
});
