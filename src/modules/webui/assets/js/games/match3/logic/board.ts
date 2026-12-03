// Board generation and match scanning. Pure rules: no DOM, no Math.random of
// its own — callers inject an RNG so every case is reproducible in tests.
import {
  coord,
  idx,
  inBounds,
  matchable,
  SIZE,
  TILES,
  type Board,
  type Cell,
  type Coord,
  type TileId,
} from "./types.js";

export interface Run {
  cells: Coord[];
  id: TileId;
  horizontal: boolean;
}

export interface MatchGroup {
  cells: Coord[];
  id: TileId;
  h: number;
  v: number;
  longest: number;
  corner: Coord | null;
}

/** Board with no ready-made lines and at least one legal move. */
export function createBoard(rng: () => number, size = SIZE): Board {
  for (let attempt = 0; attempt < 200; attempt++) {
    const board: Board = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const choices = [...TILES];
        if (c >= 2) {
          const a = board[idx(r, c - 1, size)]?.id;
          const b = board[idx(r, c - 2, size)]?.id;
          if (a && a === b) choices.splice(choices.indexOf(a), 1);
        }
        if (r >= 2) {
          const a = board[idx(r - 1, c, size)]?.id;
          const b = board[idx(r - 2, c, size)]?.id;
          if (a && a === b) choices.splice(choices.indexOf(a), 1);
        }
        const id = choices[Math.min(choices.length - 1, Math.floor(rng() * choices.length))] as TileId;
        board.push({ id, special: "none" });
      }
    }
    if (findMatches(board, size).length === 0 && findValidMoves(board, size).length > 0) return board;
  }
  // Extremely unlucky RNG: deterministic striped board as a last resort.
  const board: Board = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      board.push({ id: TILES[(r * 2 + c * 3) % TILES.length] as TileId, special: "none" });
    }
  }
  return board;
}

/** Runs of three or more equal, matchable tiles. Every cell is read twice: O(W·H). */
export function findRuns(board: readonly Cell[], size = SIZE): Run[] {
  const runs: Run[] = [];
  const scan = (start: (n: number) => Coord, length: number, horizontal: boolean): void => {
    let i = 0;
    while (i < length) {
      const first = board[idx(start(i).r, start(i).c, size)];
      let j = i + 1;
      while (j < length) {
        const next = board[idx(start(j).r, start(j).c, size)];
        if (!matchable(first) || !matchable(next) || first.id !== next.id) break;
        j++;
      }
      if (matchable(first) && j - i >= 3) {
        const cells: Coord[] = [];
        for (let n = i; n < j; n++) cells.push(start(n));
        runs.push({ cells, id: first.id, horizontal });
      }
      i = j;
    }
  };
  for (let r = 0; r < size; r++) scan((c) => ({ r, c }), size, true);
  for (let c = 0; c < size; c++) scan((r) => ({ r, c }), size, false);
  return runs;
}

/** Merge overlapping runs with a Set, so an L/T corner is counted once. */
export function findMatches(board: readonly Cell[], size = SIZE): MatchGroup[] {
  const groups: MatchGroup[] = [];
  for (const run of findRuns(board, size)) {
    const runKeys = new Set(run.cells.map((p) => idx(p.r, p.c, size)));
    const overlapping = groups.filter((g) => g.cells.some((p) => runKeys.has(idx(p.r, p.c, size))));
    const kept = groups.filter((g) => !overlapping.includes(g));
    const keys = new Set<number>(runKeys);
    for (const g of overlapping) for (const p of g.cells) keys.add(idx(p.r, p.c, size));
    let corner: Coord | null = null;
    for (const g of overlapping) {
      for (const p of run.cells) {
        if (g.cells.some((q) => q.r === p.r && q.c === p.c)) corner = p;
      }
    }
    kept.push({
      cells: [...keys].map((k) => coord(k, size)),
      id: run.id,
      h: (run.horizontal ? 1 : 0) + overlapping.reduce((sum, g) => sum + g.h, 0),
      v: (run.horizontal ? 0 : 1) + overlapping.reduce((sum, g) => sum + g.v, 0),
      longest: Math.max(run.cells.length, ...overlapping.map((g) => g.longest)),
      corner,
    });
    groups.length = 0;
    groups.push(...kept);
  }
  return groups;
}

export function isAdjacent(a: Coord, b: Coord): boolean {
  return Math.abs(a.r - b.r) + Math.abs(a.c - b.c) === 1;
}

/** Swap validity without mutating: only rows/columns through the two cells matter. */
export function wouldMatch(board: readonly Cell[], a: Coord, b: Coord, size = SIZE): boolean {
  if (!inBounds(a.r, a.c, size) || !inBounds(b.r, b.c, size) || !isAdjacent(a, b)) return false;
  const ta = board[idx(a.r, a.c, size)];
  const tb = board[idx(b.r, b.c, size)];
  if (!matchable(ta) || !matchable(tb)) return false;
  if (ta.special === "color" || tb.special === "color") return true;
  if (ta.id === tb.id) return false;
  const copy = [...board];
  copy[idx(a.r, a.c, size)] = tb;
  copy[idx(b.r, b.c, size)] = ta;
  return findMatches(copy, size).length > 0;
}

/** Right and down only: each adjacent pair is tried exactly once. */
export function findValidMoves(board: readonly Cell[], size = SIZE): Array<[Coord, Coord]> {
  const moves: Array<[Coord, Coord]> = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const a = { r, c };
      for (const b of [{ r, c: c + 1 }, { r: r + 1, c }]) {
        if (inBounds(b.r, b.c, size) && wouldMatch(board, a, b, size)) moves.push([a, b]);
      }
    }
  }
  return moves;
}

/** Fisher–Yates until no line and at least one move; null means regenerate. */
export function shuffleBoard(board: readonly Cell[], rng: () => number, size = SIZE): Board | null {
  if (board.some((tile) => !tile)) return null;
  const old = [...board];
  for (let attempt = 0; attempt < 200; attempt++) {
    const perm = old.map((_, i) => i);
    for (let i = perm.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = perm[i] as number;
      perm[i] = perm[j] as number;
      perm[j] = t;
    }
    const next = perm.map((i) => old[i] as NonNullable<Cell>);
    if (findMatches(next, size).length === 0 && findValidMoves(next, size).length > 0) return next;
  }
  return null;
}
