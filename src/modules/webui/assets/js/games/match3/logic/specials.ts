// Special tiles: shape → reward, effect areas, and breadth-first chain reactions.
// Pure rules — presentation only sees the resulting coordinate list.
import type { MatchGroup } from "./board.js";
import { idx, inBounds, TILES, type Board, type Coord, type Special, type TileId } from "./types.js";

/** Priority: five-in-a-row > L/T > four-in-a-row. */
export function classify(g: MatchGroup): Special {
  if (g.longest >= 5) return "color";
  if (g.h > 0 && g.v > 0) return "bomb";
  if (g.longest === 4) return g.h > 0 ? "lineH" : "lineV";
  return "none";
}

function commonColor(board: Board): TileId {
  const counts = new Map<TileId, number>();
  for (const tile of board) {
    if (tile) counts.set(tile.id, (counts.get(tile.id) ?? 0) + 1);
  }
  let best: TileId = TILES[0] as TileId;
  let max = -1;
  for (const id of TILES) {
    const n = counts.get(id) ?? 0;
    if (n > max) {
      best = id;
      max = n;
    }
  }
  return best;
}

export function effectArea(
  board: Board,
  at: Coord,
  special: Special,
  size: number,
  colorTarget?: TileId,
): Coord[] {
  const out: Coord[] = [];
  if (special === "lineH") {
    for (let c = 0; c < size; c++) out.push({ r: at.r, c });
  } else if (special === "lineV") {
    for (let r = 0; r < size; r++) out.push({ r, c: at.c });
  } else if (special === "bomb") {
    for (let r = at.r - 1; r <= at.r + 1; r++) {
      for (let c = at.c - 1; c <= at.c + 1; c++) {
        if (inBounds(r, c, size)) out.push({ r, c });
      }
    }
  } else if (special === "color") {
    const id = colorTarget ?? commonColor(board);
    for (let i = 0; i < board.length; i++) {
      if (board[i]?.id === id) out.push({ r: Math.floor(i / size), c: i % size });
    }
  }
  return out;
}

/** BFS over specials. `protect` holds freshly spawned tiles, cleared only later. */
export function expandClear(
  board: Board,
  seeds: Coord[],
  protect: Set<number>,
  size: number,
  colorTarget?: TileId,
): Coord[] {
  const seen = new Set<number>();
  const queue = [...seeds];
  const cleared: Coord[] = [];
  while (queue.length) {
    const p = queue.shift() as Coord;
    const k = idx(p.r, p.c, size);
    if (seen.has(k) || protect.has(k)) continue;
    seen.add(k);
    cleared.push(p);
    const tile = board[k];
    if (tile && tile.special !== "none") {
      for (const next of effectArea(board, p, tile.special, size, colorTarget)) {
        const nk = idx(next.r, next.c, size);
        if (!seen.has(nk) && !protect.has(nk)) queue.push(next);
      }
    }
  }
  return cleared;
}
