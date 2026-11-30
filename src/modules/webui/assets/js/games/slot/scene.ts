// Canvas scene for the virtual slot: blocky cabinet, three reel windows and
// pixel symbols. Colours come from the active theme (same reader as MMART
// flight), so the cabinet follows light/dark and accent changes.
import { readPalette } from "../flight/scene.js";
import type { Palette } from "../flight/world.js";
import type { SymbolId } from "./logic.js";

export interface SlotSceneState {
  reels: readonly SymbolId[];
  /** Per-reel scroll position while spinning (0..1, ignored when stopped). */
  offsets: readonly number[];
  spinning: boolean;
  win: boolean;
  time: number;
}

export const W = 356;
export const H = 196;

const UNIT = 4;
const WIN_W = 76;
const WIN_H = 92;
const WIN_Y = 50;
const WIN_X = [26, 135, 244] as const;

let palette: Palette | null = null;

export function setPalette(next: Palette): void {
  palette = next;
}

export function refreshPalette(): void {
  palette = readPalette();
}

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function symbol(ctx: CanvasRenderingContext2D, id: SymbolId, cx: number, cy: number, p: Palette): void {
  const x = Math.round(cx - 24);
  const y = Math.round(cy - 24);
  const u = UNIT;
  const box = (gx: number, gy: number, color: string, w = 1, h = 1): void => {
    px(ctx, x + gx * u, y + gy * u, w * u, h * u, color);
  };
  if (id === "mmart") {
    box(2, 2, p.accent, 8, 8);
    px(ctx, x + 3 * u, y + 4 * u, 2 * u, 2 * u, p.bg);
    px(ctx, x + 7 * u, y + 4 * u, 2 * u, 2 * u, p.bg);
    box(4, 7, p.bg, 4, 1);
    return;
  }
  if (id === "seven") {
    for (let i = 0; i < 5; i++) box(i + 2, 2, p.yellow, 1, 1);
    for (let i = 0; i < 4; i++) box(6 - i, 3 + i, p.yellow, 1, 1);
    box(3, 7, p.yellow, 4, 1);
    return;
  }
  if (id === "bell") {
    for (let row = 0; row < 5; row++) box(4 - row, 2 + row, p.fg, 1 + row * 2, 1);
    box(2, 7, p.yellow, 8, 1);
    box(5, 8, p.yellow, 2, 1);
    return;
  }
  if (id === "diamond") {
    for (let row = 0; row < 4; row++) box(4 - row, 1 + row, p.accent, 1 + row * 2, 1);
    for (let row = 0; row < 4; row++) box(1 + row, 5 + row, p.accent, 7 - row * 2, 1);
    return;
  }
  if (id === "cherry") {
    box(1, 6, p.red, 3, 3);
    box(6, 6, p.red, 3, 3);
    box(4, 2, p.green, 1, 4);
    box(5, 3, p.green, 3, 1);
    return;
  }
  box(2, 3, p.green, 8, 4);
  box(1, 4, p.yellow, 1, 2);
  box(10, 4, p.yellow, 1, 2);
  box(4, 5, p.bg, 1, 1);
  box(7, 5, p.bg, 1, 1);
}

function reel(ctx: CanvasRenderingContext2D, x: number, state: SlotSceneState, i: number, p: Palette): void {
  const cy = WIN_Y + WIN_H / 2;
  const offset = state.spinning ? (state.offsets[i] ?? 0) : 0;
  const scroll = offset * WIN_H;
  const id = state.reels[i] ?? "cherry";
  const next = SYMBOL_ORDER[(SYMBOL_ORDER.indexOf(id) + 1) % SYMBOL_ORDER.length] as SymbolId;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, WIN_Y, WIN_W, WIN_H);
  ctx.clip();
  px(ctx, x, WIN_Y, WIN_W, WIN_H, p.surface);
  symbol(ctx, id, x + WIN_W / 2, cy - scroll, p);
  symbol(ctx, next, x + WIN_W / 2, cy + WIN_H - scroll, p);
  if (state.spinning) {
    for (let y = WIN_Y; y < WIN_Y + WIN_H; y += 8) px(ctx, x, y, WIN_W, 2, p.bg);
  }
  ctx.restore();
  px(ctx, x, WIN_Y, WIN_W, 1, p.border);
  px(ctx, x, WIN_Y + WIN_H - 1, WIN_W, 1, p.border);
  px(ctx, x, WIN_Y, 1, WIN_H, p.border);
  px(ctx, x + WIN_W - 1, WIN_Y, 1, WIN_H, p.border);
}

const SYMBOL_ORDER: readonly SymbolId[] = ["mmart", "seven", "bell", "diamond", "cherry", "lemon"];

function marquee(ctx: CanvasRenderingContext2D, p: Palette, time: number): void {
  px(ctx, 16, 14, W - 32, 26, p.panel);
  px(ctx, 16, 14, W - 32, 2, p.accent);
  const phase = Math.floor(time * 3) % 2 === 0;
  for (let i = 0; i < 5; i++) {
    px(ctx, 30 + i * 62, 34, 22, 3, phase ? p.accent : p.yellow);
  }
}

/** Draws one frame into the slot canvas (logical W×H, CSS scales it). */
export function drawScene(ctx: CanvasRenderingContext2D, state: SlotSceneState): void {
  const p = palette ?? refreshPaletteOrFallback();
  ctx.clearRect(0, 0, W, H);
  px(ctx, 4, 4, W - 8, H - 8, p.panel);
  px(ctx, 4, 4, W - 8, 2, p.border);
  px(ctx, 4, H - 6, W - 8, 2, p.border);
  marquee(ctx, p, state.time);
  for (let i = 0; i < WIN_X.length; i++) {
    px(ctx, (WIN_X[i] as number) - 3, WIN_Y - 3, WIN_W + 6, WIN_H + 6, p.bg);
    reel(ctx, WIN_X[i] as number, state, i, p);
  }
  px(ctx, 22, 88, W - 44, 2, state.win ? p.yellow : p.accent);
  px(ctx, 22, 90, W - 44, 1, p.bg);
  if (state.win) {
    for (let i = 0; i < WIN_X.length; i++) {
      const x = (WIN_X[i] as number) - 3;
      px(ctx, x, WIN_Y - 3, WIN_W + 6, 2, p.yellow);
      px(ctx, x, WIN_Y + WIN_H + 1, WIN_W + 6, 2, p.yellow);
    }
    for (let i = 0; i < 8; i++) {
      const sx = 20 + ((i * 47 + Math.floor(state.time * 60)) % (W - 40));
      const sy = 20 + ((i * 31 + Math.floor(state.time * 90)) % (H - 40));
      px(ctx, sx, sy, 3, 3, i % 2 ? p.accent : p.yellow);
    }
  }
  px(ctx, 16, H - 26, 80, 8, p.surface);
  px(ctx, W - 96, H - 26, 80, 8, p.surface);
}

function refreshPaletteOrFallback(): Palette {
  refreshPalette();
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

export { SYMBOL_ORDER };
