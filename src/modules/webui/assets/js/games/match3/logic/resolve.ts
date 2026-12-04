// One player move: swap → waves of (match, clear, collapse, refill) → deadlock
// recovery. Pure rules; the scene animates the returned events afterwards.
import { findMatches, findValidMoves, isAdjacent, shuffleBoard, wouldMatch } from "./board.js";
import { classify, expandClear } from "./specials.js";
import { idx, SIZE, TILES, type Board, type Coord, type Tile, type TileId } from "./types.js";

export interface MoveEvent { from: Coord; to: Coord; }
export interface SpawnEvent { at: Coord; tile: Tile; drop: number; }
export interface Wave {
  chain: number;
  cleared: Coord[];
  moves: MoveEvent[];
  spawns: SpawnEvent[];
  points: number;
  /** Board snapshots bracketing this wave, so the scene can animate real movement. */
  before: Board;
  after: Board;
}

/** Columns touched by falling tiles — used for the scene's motion cue. */
export function fallColumns(wave: Wave): Coord[] {
  const cols = new Set<number>();
  for (const move of wave.moves) cols.add(move.to.c);
  for (const spawn of wave.spawns) cols.add(spawn.at.c);
  return [...cols].map((c) => ({ r: 0, c }));
}
export interface TurnResult {
  ok: boolean;
  waves: Wave[];
  total: number;
  shuffled: boolean;
  perm: number[] | null;
  specials: SpawnEvent[];
}

/** Two pointers per column; vacated cells become `null` for refill(). */
function collapse(board: Board, size: number): MoveEvent[] {
  const moves: MoveEvent[] = [];
  for (let c = 0; c < size; c++) {
    let write = size - 1;
    for (let r = size - 1; r >= 0; r--) {
      const tile = board[idx(r, c, size)];
      if (!tile) continue;
      if (r !== write) {
        board[idx(write, c, size)] = tile;
        board[idx(r, c, size)] = null;
        moves.push({ from: { r, c }, to: { r: write, c } });
      }
      write--;
    }
  }
  return moves;
}

function refill(board: Board, rng: () => number, size: number, ids: readonly TileId[]): SpawnEvent[] {
  const spawns: SpawnEvent[] = [];
  for (let c = 0; c < size; c++) {
    let empty = 0;
    while (empty < size && board[idx(empty, c, size)] === null) empty++;
    for (let r = 0; r < empty; r++) {
      const id = ids[Math.min(ids.length - 1, Math.floor(rng() * ids.length))] as TileId;
      const tile: Tile = { id, special: "none" };
      board[idx(r, c, size)] = tile;
      spawns.push({ at: { r, c }, tile, drop: empty - r });
    }
  }
  return spawns;
}

export function playMove(
  board: Board,
  a: Coord,
  b: Coord,
  rng: () => number,
  size = SIZE,
  ids: readonly TileId[] = TILES,
): TurnResult {
  const fail: TurnResult = { ok: false, waves: [], total: 0, shuffled: false, perm: null, specials: [] };
  if (!isAdjacent(a, b) || !wouldMatch(board, a, b, size)) return fail;
  const ta = board[idx(a.r, a.c, size)];
  const tb = board[idx(b.r, b.c, size)];
  if (!ta || !tb) return fail;
  board[idx(a.r, a.c, size)] = tb;
  board[idx(b.r, b.c, size)] = ta;

  const waves: Wave[] = [];
  const specials: SpawnEvent[] = [];
  let chain = 0;
  let total = 0;
  let colorTarget: TileId | undefined;
  let bombAt: Coord | undefined;
  if (ta.special === "color") { colorTarget = tb.id; bombAt = b; }
  if (tb.special === "color") { colorTarget = ta.id; bombAt = a; }

  while (true) {
    const groups = findMatches(board, size);
    if (groups.length === 0 && !colorTarget) break;
    chain++;
    const protect = new Set<number>();
    const spawned: SpawnEvent[] = [];
    const prefer = [b, a];
    for (const g of groups) {
      const sp = classify(g);
      if (sp === "none") continue;
      const at = prefer.find((p) => g.cells.some((q) => q.r === p.r && q.c === p.c))
        ?? g.corner ?? g.cells[Math.floor(g.cells.length / 2)]!;
      const k = idx(at.r, at.c, size);
      if (protect.has(k)) continue;
      protect.add(k);
      spawned.push({ at, tile: { id: g.id, special: sp }, drop: 0 });
    }
    const seeds = groups.flatMap((g) => g.cells);
    if (colorTarget && bombAt) seeds.push(bombAt);
    const cleared = expandClear(board, seeds, protect, size, colorTarget);
    colorTarget = undefined;
    bombAt = undefined;
    for (const s of spawned) board[idx(s.at.r, s.at.c, size)] = s.tile;
    const before = board.map((tile) => (tile ? { ...tile } : null));
    const points = cleared.length * 10 * chain + spawned.length * 50;
    total += points;
    for (const p of cleared) {
      const k = idx(p.r, p.c, size);
      if (!protect.has(k)) board[k] = null;
    }
    const moves = collapse(board, size);
    const spawns = refill(board, rng, size, ids);
    const after = board.map((tile) => (tile ? { ...tile } : null));
    waves.push({ chain, cleared, moves, spawns, points, before, after });
    specials.push(...spawned);
    if (chain > 100) break; // defensive cap against pathological RNG
  }

  let shuffled = false;
  let perm: number[] | null = null;
  if (findValidMoves(board, size).length === 0) {
    const next = shuffleBoard(board, rng, size);
    shuffled = next !== null;
    if (next) {
      perm = board.map((tile, i) => next.indexOf(tile));
      board.splice(0, board.length, ...next);
    }
  }
  return { ok: true, waves, total, shuffled, perm, specials };
}
