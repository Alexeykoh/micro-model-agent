// Canvas scene for match-3. The board is drawn from the shared theme palette;
// the mascot is the same pixel MMART used by flight and the slot machine.
import { drawMascotAt, readPalette } from "../flight/scene.js";
import type { Palette } from "../flight/world.js";
import { drawGem } from "./gems.js";
import { idx, SIZE, type Cell, type Coord } from "./logic/types.js";

export const W = 364;
export const H = 392;
const CELL = 44;
/** 28px on the sides and 36px above/below the 7×7 board — room to breathe. */
const BOARD_X = 28;
const BOARD_Y = 36;

export type EffectKind = "swap" | "clear" | "fall" | "win" | "lose";
export interface Match3Effect {
  kind: EffectKind;
  cells: Coord[];
  t: number;
  chain: number;
}
export interface SceneState {
  board: readonly Cell[];
  selected: Coord | null;
  cursor: Coord;
  time: number;
  effect: Match3Effect | null;
  over: boolean;
}

let palette: Palette | null = null;

export function refreshPalette(): void {
  palette = readPalette();
}

function currentPalette(): Palette {
  if (!palette) refreshPalette();
  return (
    palette ?? {
      bg: "#141414",
      panel: "#191919",
      surface: "#1f1f1f",
      accent: "#c4a8ec",
      border: "#2e2e2e",
      fg: "#e6edf3",
      dim: "#a3a3a3",
      green: "#8bd450",
      red: "#e08080",
      yellow: "#d9a45b",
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

function effect(ctx: CanvasRenderingContext2D, p: Palette, state: SceneState): void {
  const fx = state.effect;
  if (!fx) return;
  ctx.globalAlpha = Math.max(0.15, 1 - fx.t);
  if (fx.kind === "clear" || fx.kind === "win") {
    for (const at of fx.cells) {
      const { x, y } = origin(at);
      for (let i = 0; i < 4; i++) {
        const sx = x + ((i * 13 + Math.floor(state.time * 40)) % (CELL - 6));
        const sy = y + ((i * 19 + Math.floor(state.time * 55)) % (CELL - 6));
        px(ctx, sx, sy, 4, 4, i % 2 ? p.accent : p.yellow);
      }
    }
  } else if (fx.kind === "fall") {
    for (const at of fx.cells) {
      const { x } = origin(at);
      for (let y = BOARD_Y; y < BOARD_Y + SIZE * CELL; y += 12) {
        px(ctx, x + 18, y + Math.floor(state.time * 30) % 12, 8, 4, p.dim);
      }
    }
  } else if (fx.kind === "swap" && fx.cells.length === 2) {
    const a = origin(fx.cells[0] as Coord);
    const b = origin(fx.cells[1] as Coord);
    px(ctx, Math.min(a.x, b.x) + 18, Math.min(a.y, b.y) + 20, Math.abs(a.x - b.x) + 8, 4, p.accent);
    px(ctx, Math.min(a.x, b.x) + 20, Math.min(a.y, b.y) + 18, 4, Math.abs(a.y - b.y) + 8, p.accent);
  } else if (fx.kind === "lose") {
    px(ctx, 4, 4, W - 8, H - 8, p.bg);
  }
  ctx.globalAlpha = 1;
}

/** Draws one frame into the match-3 canvas (logical W×H, CSS scales it). */
export function drawScene(ctx: CanvasRenderingContext2D, state: SceneState): void {
  const p = currentPalette();
  ctx.clearRect(0, 0, W, H);
  frame(ctx, p, state.time);
  grid(ctx, p);
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const tile = state.board[cellKey({ r, c })];
      if (!tile) continue;
      const { x, y } = origin({ r, c });
      drawGem(ctx, x, y, tile, p);
    }
  }
  if (state.cursor) cursor(ctx, p, state.cursor, state.selected ? p.dim : p.accent);
  if (state.selected) cursor(ctx, p, state.selected, p.accent);
  effect(ctx, p, state);
  drawMascotAt(
    ctx,
    p,
    W - 30,
    H - 22,
    state.over ? "over" : "ready",
    0.7,
    true,
    state.over ? "sad" : "ok",
  );
}
