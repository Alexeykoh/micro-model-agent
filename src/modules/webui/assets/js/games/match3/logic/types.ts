// Shared vocabulary for the match-3 rules. `null` exists only DURING a wave
// (cells already cleared); a resting board never contains it.

export type TileId = "mmart" | "gear" | "star" | "diamond" | "bulb";
export type Special = "none" | "lineH" | "lineV" | "bomb" | "color";

export interface Tile {
  id: TileId;
  special: Special;
}
export interface Coord {
  r: number;
  c: number;
}

export type Cell = Tile | null;
export type Board = Cell[];

export const SIZE = 7;
export const TILES: readonly TileId[] = ["mmart", "gear", "star", "diamond", "bulb"];

export function idx(r: number, c: number, size = SIZE): number {
  return r * size + c;
}

export function coord(i: number, size = SIZE): Coord {
  return { r: Math.floor(i / size), c: i % size };
}

export function inBounds(r: number, c: number, size = SIZE): boolean {
  return r >= 0 && c >= 0 && r < size && c < size;
}

/** Colour bombs are never part of a line — they are activated by a swap. */
export function matchable(tile: Cell | undefined): tile is Tile {
  return !!tile && tile.special !== "color";
}
