// Canvas scene for match-3. Tiles are drawn from wave snapshots, so a move is
// animated tile-by-tile (swap, clear, fall) instead of a picture swap.
import { drawMascotAt, readPalette } from "../flight/scene.js";
import type { Palette } from "../flight/world.js";
import { drawCombo } from "./banner.js";
import { drawGem, specialColor } from "./gems.js";
import type { Wave } from "./logic/resolve.js";
import { coord, idx, SIZE, type Board, type Cell, type Coord } from "./logic/types.js";

export const W = 364;
export const H = 420;
const CELL = 44;
/** 28px on the sides; the 64px top strip holds the combo shout above the grid. */
const BOARD_X = 28;
const BOARD_Y = 64;

export type MascotMood = "ok" | "error" | "warning" | "sad";
export interface MascotState {
  mood: MascotMood;
  hop: number;
}
export interface Match3Effect {
  kind: "swap" | "clear" | "fall" | "win" | "lose";
  cells: Coord[];
  t: number;
  chain: number;
  /** Pre-move board for a swap, or wave snapshots for clear/fall. */
  source?: Board;
  wave?: Wave;
  swap?: { a: Coord; b: Coord };
}
export interface SceneState {
  board: readonly Cell[];
  selected: Coord | null;
  cursor: Coord;
  time: number;
  effect: Match3Effect | null;
  mascot: MascotState;
  over: boolean;
  combo: { chain: number; progress: number } | null;
}

let palette: Palette | null = null;

export function refreshPalette(): void {
  palette = readPalette();
}

function currentPalette(): Palette {
  if (!palette) refreshPalette();
  return (
    palette ?? {
      bg: "#141414", panel: "#191919", surface: "#1f1f1f", accent: "#c4a8ec",
      border: "#2e2e2e", fg: "#e6edf3", dim: "#a3a3a3", green: "#8bd450",
      red: "#e08080", yellow: "#d9a45b",
    }
  );
}

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function origin(p: Coord): { x: number; y: number } {
  return { x: BOARD_X + p.c * CELL, y: BOARD_Y + p.r * CELL };
}

function cellKey(p: Coord): number {
  return idx(p.r, p.c, SIZE);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function frame(ctx: CanvasRenderingContext2D, p: Palette, time: number): void {
  px(ctx, 4, 4, W - 8, H - 8, p.panel);
  px(ctx, 4, 4, W - 8, 2, p.border);
  px(ctx, 4, H - 6, W - 8, 2, p.border);
  px(ctx, 16, 10, W - 32, 6, p.surface);
  const lit = Math.floor(time * 3) % 2 === 0;
  for (let i = 0; i < 5; i++) px(ctx, 28 + i * 62, 12, 20, 2, lit ? p.accent : p.yellow);
}

function grid(ctx: CanvasRenderingContext2D, p: Palette): void {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const { x, y } = origin({ r, c });
      px(ctx, x + 1, y + 1, CELL - 2, CELL - 2, (r + c) % 2 ? p.bg : p.surface);
    }
  }
  px(ctx, BOARD_X - 2, BOARD_Y - 2, SIZE * CELL + 4, 2, p.border);
  px(ctx, BOARD_X - 2, BOARD_Y + SIZE * CELL, SIZE * CELL + 4, 2, p.border);
  px(ctx, BOARD_X - 2, BOARD_Y - 2, 2, SIZE * CELL + 4, p.border);
  px(ctx, BOARD_X + SIZE * CELL, BOARD_Y - 2, 2, SIZE * CELL + 4, p.border);
}

function cursor(ctx: CanvasRenderingContext2D, p: Palette, at: Coord, color: string): void {
  const { x, y } = origin(at);
  px(ctx, x + 1, y + 1, CELL - 2, 2, color);
  px(ctx, x + 1, y + CELL - 3, CELL - 2, 2, color);
  px(ctx, x + 1, y + 1, 2, CELL - 2, color);
  px(ctx, x + CELL - 3, y + 1, 2, CELL - 2, color);
}

function drawBoard(ctx: CanvasRenderingContext2D, p: Palette, board: readonly Cell[], time: number): void {
  for (let i = 0; i < board.length; i++) {
    const tile = board[i];
    if (!tile) continue;
    const { x, y } = origin(coord(i, SIZE));
    if (tile.special !== "none") {
      ctx.globalAlpha = 0.4 + 0.4 * (0.5 + 0.5 * Math.sin(time * 9));
      const edge = specialColor(tile.special, p);
      px(ctx, x - 1, y - 1, CELL + 2, 2, edge);
      px(ctx, x - 1, y + CELL - 1, CELL + 2, 2, edge);
      px(ctx, x - 1, y - 1, 2, CELL + 2, edge);
      px(ctx, x + CELL - 1, y - 1, 2, CELL + 2, edge);
      ctx.globalAlpha = 1;
    }
    drawGem(ctx, x, y, tile, p, time);
  }
}

function drawTiles(ctx: CanvasRenderingContext2D, p: Palette, state: SceneState): void {
  const fx = state.effect;
  if (fx?.kind === "swap" && fx.source && fx.swap) {
    const { a, b } = fx.swap;
    const skip = new Set([cellKey(a), cellKey(b)]);
    for (let i = 0; i < fx.source.length; i++) {
      if (!skip.has(i)) {
        const tile = fx.source[i];
        if (tile) {
          const o = origin(coord(i, SIZE));
          drawGem(ctx, o.x, o.y, tile, p, state.time);
        }
      }
    }
    const ta = fx.source[cellKey(a)];
    const tb = fx.source[cellKey(b)];
    const pa = origin(a);
    const pb = origin(b);
    if (ta) drawGem(ctx, mix(pa.x, pb.x, fx.t), mix(pa.y, pb.y, fx.t), ta, p, state.time);
    if (tb) drawGem(ctx, mix(pb.x, pa.x, fx.t), mix(pb.y, pa.y, fx.t), tb, p, state.time);
    return;
  }
  if (fx?.kind === "clear" && fx.wave) {
    drawBoard(ctx, p, fx.wave.before, state.time);
    ctx.globalAlpha = 1 - 0.85 * fx.t;
    for (const at of fx.wave.cleared) {
      const o = origin(at);
      const tile = fx.wave.before[cellKey(at)];
      if (tile) drawGem(ctx, o.x, o.y - fx.t * 6, tile, p, state.time);
    }
    ctx.globalAlpha = 1;
    return;
  }
  if (fx?.kind === "fall" && fx.wave) {
    const wave = fx.wave;
    const targets = new Set<number>();
    for (const move of wave.moves) targets.add(cellKey(move.to));
    for (const spawn of wave.spawns) targets.add(cellKey(spawn.at));
    for (let i = 0; i < wave.after.length; i++) {
      if (targets.has(i)) continue;
      const tile = wave.after[i];
      if (tile) {
        const o = origin(coord(i, SIZE));
        drawGem(ctx, o.x, o.y, tile, p, state.time);
      }
    }
    const eased = 1 - Math.pow(1 - fx.t, 3);
    for (const move of wave.moves) {
      const tile = wave.before[cellKey(move.from)] ?? wave.after[cellKey(move.to)];
      if (!tile) continue;
      const from = origin(move.from);
      const to = origin(move.to);
      drawGem(ctx, mix(from.x, to.x, eased), mix(from.y, to.y, eased), tile, p, state.time);
    }
    for (const spawn of wave.spawns) {
      const o = origin(spawn.at);
      drawGem(ctx, o.x, mix(o.y - spawn.drop * CELL, o.y, eased), spawn.tile, p, state.time);
    }
    return;
  }
  drawBoard(ctx, p, state.board, state.time);
}

function effect(ctx: CanvasRenderingContext2D, p: Palette, state: SceneState): void {
  const fx = state.effect;
  if (!fx) return;
  ctx.globalAlpha = Math.max(0.15, 1 - fx.t);
  if (fx.kind === "clear" || fx.kind === "win") {
    for (const at of fx.cells) {
      const { x, y } = origin(at);
      for (let i = 0; i < 4; i++) {
        px(ctx, x + ((i * 13 + Math.floor(state.time * 40)) % (CELL - 6)),
          y + ((i * 19 + Math.floor(state.time * 55)) % (CELL - 6)), 4, 4, i % 2 ? p.accent : p.yellow);
      }
    }
  } else if (fx.kind === "fall") {
    for (const at of fx.cells) {
      const { x } = origin(at);
      for (let y = BOARD_Y; y < BOARD_Y + SIZE * CELL; y += 12) {
        px(ctx, x + 18, y + Math.floor(state.time * 30) % 12, 8, 4, p.dim);
      }
    }
  }
  ctx.globalAlpha = 1;
}

/** Draws one frame into the match-3 canvas (logical W×H, CSS scales it). */
export function drawScene(ctx: CanvasRenderingContext2D, state: SceneState): void {
  const p = currentPalette();
  ctx.clearRect(0, 0, W, H);
  frame(ctx, p, state.time);
  grid(ctx, p);
  drawTiles(ctx, p, state);
  if (state.cursor) cursor(ctx, p, state.cursor, state.selected ? p.dim : p.accent);
  if (state.selected) cursor(ctx, p, state.selected, p.accent);
  effect(ctx, p, state);
  // The shout outlives the clear/fall effects so a cascade can be read.
  if (state.combo) {
    drawCombo(ctx, p, W / 2, BOARD_Y - 22, state.combo.chain, state.combo.progress, state.time);
  }
  const hop = Math.abs(Math.sin(state.time * 9)) * state.mascot.hop;
  const phase = state.over ? "over" : state.effect ? "playing" : "ready";
  drawMascotAt(ctx, p, W - 30, H - 22 - hop, phase, 0.7, true, state.mascot.mood);
}
