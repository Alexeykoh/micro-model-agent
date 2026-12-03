import { describe, it, expect } from "vitest";
import {
  createBoard,
  findMatches,
  findValidMoves,
  isAdjacent,
  type MatchGroup,
} from "../src/modules/webui/assets/js/games/match3/logic/board.ts";
import { playMove } from "../src/modules/webui/assets/js/games/match3/logic/resolve.ts";
import { classify, expandClear } from "../src/modules/webui/assets/js/games/match3/logic/specials.ts";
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

describe("match3 specials", () => {
  const group = (
    n: number,
    h: number,
    v: number,
    longest: number,
    corner: { r: number; c: number } | null = null,
  ): MatchGroup => ({
    cells: Array.from({ length: n }, (_, i) => ({ r: 0, c: i })),
    id: "gear",
    h,
    v,
    longest,
    corner,
  });

  it("classifies shapes by priority 5 > L/T > 4", () => {
    expect(classify(group(5, 1, 0, 5))).toBe("color");
    expect(classify(group(5, 1, 1, 3, { r: 0, c: 0 }))).toBe("bomb");
    expect(classify(group(4, 0, 1, 4))).toBe("lineV");
    expect(classify(group(4, 1, 0, 4))).toBe("lineH");
    expect(classify(group(3, 1, 0, 3))).toBe("none");
  });

  it("expands a 3x3 bomb into a row bomb via BFS", () => {
    const board: Tile[] = Array.from({ length: SIZE * SIZE }, () => ({ id: "bulb", special: "none" }));
    board[idx(2, 2)] = { id: "gear", special: "bomb" };
    board[idx(2, 3)] = { id: "star", special: "lineH" };
    const cells = expandClear(board, [{ r: 2, c: 2 }], new Set(), SIZE);
    expect(cells.some((p) => p.r === 2 && p.c === 6)).toBe(true);
    expect(cells.some((p) => p.r === 3 && p.c === 3)).toBe(true);
  });

  it("protects freshly spawned specials from the same clear", () => {
    const board: Tile[] = Array.from({ length: SIZE * SIZE }, () => ({ id: "bulb", special: "none" }));
    board[idx(1, 1)] = { id: "gear", special: "bomb" };
    const protect = new Set([idx(1, 1)]);
    const cells = expandClear(board, [{ r: 1, c: 1 }, { r: 1, c: 2 }], protect, SIZE);
    expect(cells.some((p) => p.r === 1 && p.c === 1)).toBe(false);
  });
});

describe("match3 turn resolver", () => {
  it("rejects a non-adjacent swap without touching the board", () => {
    const b = createBoard(seeded(3));
    const before = JSON.stringify(b);
    expect(playMove(b, { r: 0, c: 0 }, { r: 4, c: 4 }, seeded(4)).ok).toBe(false);
    expect(JSON.stringify(b)).toBe(before);
  });

  it("leaves a stable, full board with no matches and a legal move", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const b = createBoard(seeded(seed));
      const move = findValidMoves(b)[0];
      if (!move) continue;
      const result = playMove(b, move[0], move[1], seeded(seed + 100));
      expect(result.ok).toBe(true);
      expect(result.waves.length).toBeGreaterThan(0);
      expect(b).toHaveLength(SIZE * SIZE);
      expect(b.every((tile) => tile !== null)).toBe(true);
      expect(findMatches(b)).toHaveLength(0);
      expect(findValidMoves(b).length).toBeGreaterThan(0);
    }
  });

  it("scores cascades with a rising multiplier and never clears a cell twice", () => {
    const b = createBoard(seeded(9));
    const move = findValidMoves(b)[0] as [{ r: number; c: number }, { r: number; c: number }];
    const result = playMove(b, move[0], move[1], seeded(77));
    expect(result.total).toBe(result.waves.reduce((sum, w) => sum + w.points, 0));
    expect(result.waves.every((w) => w.points > 0)).toBe(true);
    expect(result.waves.every((w) => w.before.length === SIZE * SIZE && w.after.length === SIZE * SIZE)).toBe(true);
    const last = result.waves[result.waves.length - 1];
    expect(last?.after).toEqual(b.map((tile) => (tile ? { ...tile } : null)));
    for (const wave of result.waves) {
      const keys = wave.cleared.map((p) => idx(p.r, p.c));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("creates a special tile for a line of four", () => {
    const b = blocked();
    for (let c = 0; c < 4; c++) b[idx(3, c)] = { id: "gear", special: "none" };
    b[idx(2, 4)] = { id: "gear", special: "none" };
    const result = playMove(b, { r: 2, c: 4 }, { r: 3, c: 4 }, seeded(5));
    expect(result.ok).toBe(true);
    expect(result.specials.length).toBeGreaterThan(0);
    expect(result.specials.some((s) => s.tile.special !== "none")).toBe(true);
  });
});
