// Pixel tiles for match-3. Special tiles get a bright pulsing halo and a bold
// badge so a line bomb / area bomb / colour bomb reads at a glance.
import type { Palette } from "../flight/world.js";
import type { Special, Tile } from "./logic/types.js";

const UNIT = 4;
const INSET = 4;

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export const CELL = 44;

export function specialColor(special: Special, p: Palette): string {
  if (special === "lineH" || special === "lineV") return p.yellow;
  if (special === "bomb") return p.red;
  if (special === "color") return p.accent;
  return p.bg;
}

function halo(ctx: CanvasRenderingContext2D, x: number, y: number, special: Special, p: Palette, time: number): void {
  if (special === "none") return;
  const pulse = 0.5 + 0.5 * Math.sin(time * 9);
  const color = specialColor(special, p);
  ctx.globalAlpha = 0.16 + pulse * 0.26;
  px(ctx, x + 1, y + 1, CELL - 2, CELL - 2, color);
  ctx.globalAlpha = 0.45 + pulse * 0.55;
  for (const [cx, cy] of [[2, 2], [CELL - 8, 2], [2, CELL - 8], [CELL - 8, CELL - 8]]) {
    px(ctx, x + cx, y + cy, 6, 2, color);
    px(ctx, x + cx, y + cy, 2, 6, color);
  }
  ctx.globalAlpha = 1;
}

function badge(ctx: CanvasRenderingContext2D, x: number, y: number, special: Special, p: Palette, time: number): void {
  if (special === "none") return;
  const spark = Math.sin(time * 14) > 0;
  if (special === "lineH") {
    px(ctx, x, y + 16, CELL, 12, p.bg);
    px(ctx, x, y + 18, CELL, 8, p.yellow);
    px(ctx, x + 2, y + 20, CELL - 4, 3, p.fg);
    px(ctx, x, y + 16, 5, 12, p.yellow);
    px(ctx, x + 5, y + 18, 5, 8, p.yellow);
    px(ctx, x + CELL - 5, y + 16, 5, 12, p.yellow);
    px(ctx, x + CELL - 10, y + 18, 5, 8, p.yellow);
    if (spark) px(ctx, x + 19, y + 14, 6, 2, p.fg);
  } else if (special === "lineV") {
    px(ctx, x + 16, y, 12, CELL, p.bg);
    px(ctx, x + 18, y, 8, CELL, p.yellow);
    px(ctx, x + 20, y + 2, 3, CELL - 4, p.fg);
    px(ctx, x + 16, y, 12, 5, p.yellow);
    px(ctx, x + 18, y + 5, 8, 5, p.yellow);
    px(ctx, x + 16, y + CELL - 5, 12, 5, p.yellow);
    px(ctx, x + 18, y + CELL - 10, 8, 5, p.yellow);
    if (spark) px(ctx, x + 14, y + 19, 2, 6, p.fg);
  } else if (special === "bomb") {
    px(ctx, x + 2, y + 2, CELL - 4, CELL - 4, p.bg);
    px(ctx, x, y, CELL, 7, p.red);
    px(ctx, x, y + CELL - 7, CELL, 7, p.red);
    px(ctx, x, y, 7, CELL, p.red);
    px(ctx, x + CELL - 7, y, 7, CELL, p.red);
    px(ctx, x + 2, y + 2, CELL - 4, 3, p.yellow);
    px(ctx, x + 2, y + CELL - 5, CELL - 4, 3, p.yellow);
    px(ctx, x + 2, y + 2, 3, CELL - 4, p.yellow);
    px(ctx, x + CELL - 5, y + 2, 3, CELL - 4, p.yellow);
    px(ctx, x + 16, y + 16, 12, 12, p.yellow);
    px(ctx, x + 19, y + 19, 6, 6, p.fg);
    if (spark) {
      px(ctx, x + 10, y + 10, 4, 4, p.yellow);
      px(ctx, x + 30, y + 10, 4, 4, p.yellow);
      px(ctx, x + 10, y + 30, 4, 4, p.yellow);
      px(ctx, x + 30, y + 30, 4, 4, p.yellow);
    }
  } else if (special === "color") {
    px(ctx, x, y, CELL, CELL, p.bg);
    px(ctx, x + 3, y + 3, 18, 18, p.accent);
    px(ctx, x + CELL - 21, y + 3, 18, 18, p.yellow);
    px(ctx, x + 3, y + CELL - 21, 18, 18, p.green);
    px(ctx, x + CELL - 21, y + CELL - 21, 18, 18, p.red);
    px(ctx, x + 16, y + 16, 12, 12, p.bg);
    px(ctx, x + 19, y + 19, 6, 6, p.fg);
    if (spark) {
      px(ctx, x + 20, y + 1, 4, 4, p.fg);
      px(ctx, x + CELL - 24, y + 20, 4, 4, p.fg);
    }
  }
}

export function drawSpecialBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  special: Special,
  p: Palette,
  time = 0,
): void {
  badge(ctx, x, y, special, p, time);
}

export function drawGem(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tile: Tile,
  p: Palette,
  time = 0,
): void {
  halo(ctx, x, y, tile.special, p, time);
  const box = (gx: number, gy: number, color: string, w = 1, h = 1): void => {
    px(ctx, x + INSET + gx * UNIT, y + INSET + gy * UNIT, w * UNIT, h * UNIT, color);
  };
  if (tile.id === "mmart") {
    box(1, 1, p.accent, 7, 7);
    box(2, 3, p.bg, 1, 2);
    box(6, 3, p.bg, 1, 2);
    box(3, 6, p.bg, 3, 1);
  } else if (tile.id === "gear") {
    box(3, 0, p.fg, 4, 1);
    box(4, 9, p.fg, 4, 1);
    box(3, 4, p.fg, 1, 4);
    box(9, 4, p.fg, 1, 4);
    box(2, 2, p.accent, 5, 5);
    box(3, 3, p.bg, 3, 3);
  } else if (tile.id === "star") {
    box(4, 0, p.yellow);
    box(3, 1, p.yellow, 3);
    box(2, 2, p.yellow, 5);
    box(1, 3, p.yellow, 7);
    box(0, 4, p.yellow, 9);
    box(2, 5, p.yellow, 5);
    box(2, 6, p.yellow, 5);
    box(3, 7, p.yellow, 3);
    box(4, 8, p.yellow);
  } else if (tile.id === "diamond") {
    // Emerald: a full faceted diamond with a bright left edge and a shaded right facet.
    box(3, 0, p.green, 3);
    box(2, 1, p.green, 5);
    box(1, 2, p.green, 7);
    box(0, 3, p.green, 9);
    box(1, 4, p.green, 7);
    box(2, 5, p.green, 5);
    box(3, 6, p.green, 3);
    box(4, 7, p.green);
    box(3, 1, p.fg);
    box(3, 2, p.fg, 1, 2);
    box(2, 4, p.fg, 1, 2);
    box(5, 3, p.bg, 1, 3);
    box(6, 4, p.bg, 1, 2);
    box(3, 5, p.fg);
  } else {
    box(3, 0, p.yellow, 3);
    box(2, 1, p.yellow, 5);
    box(2, 2, p.yellow, 5);
    box(1, 3, p.yellow, 7);
    box(1, 4, p.yellow, 7);
    box(3, 3, p.bg);
    box(3, 6, p.fg, 3);
    box(3, 7, p.fg, 3);
    box(4, 8, p.fg);
  }
  badge(ctx, x, y, tile.special, p, time);
}
