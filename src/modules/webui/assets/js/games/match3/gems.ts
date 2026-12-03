// Pixel tiles for match-3: the same 4px grid and theme colours as the slot
// symbols, with distinct silhouettes so five tile ids stay readable on a grid.
import type { Palette } from "../flight/world.js";
import type { Special, Tile } from "./logic/types.js";

const UNIT = 4;

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function badge(ctx: CanvasRenderingContext2D, x: number, y: number, special: Special, p: Palette): void {
  if (special === "lineH") {
    ctx.globalAlpha = 0.75;
    px(ctx, x + 2, y + 18, CELL - 4, 4, p.yellow);
    ctx.globalAlpha = 1;
  } else if (special === "lineV") {
    ctx.globalAlpha = 0.75;
    px(ctx, x + 18, y + 2, 4, CELL - 4, p.yellow);
    ctx.globalAlpha = 1;
  } else if (special === "bomb") {
    px(ctx, x + 1, y + 1, CELL - 2, 2, p.red);
    px(ctx, x + 1, y + CELL - 3, CELL - 2, 2, p.red);
    px(ctx, x + 1, y + 1, 2, CELL - 2, p.red);
    px(ctx, x + CELL - 3, y + 1, 2, CELL - 2, p.red);
  } else if (special === "color") {
    px(ctx, x + 2, y + 2, 8, 8, p.accent);
    px(ctx, x + CELL - 10, y + 2, 8, 8, p.yellow);
    px(ctx, x + 2, y + CELL - 10, 8, 8, p.green);
    px(ctx, x + CELL - 10, y + CELL - 10, 8, 8, p.red);
  }
}

export const CELL = 44;

export function drawSpecialBadge(ctx: CanvasRenderingContext2D, x: number, y: number, special: Special, p: Palette): void {
  badge(ctx, x, y, special, p);
}

export function drawGem(ctx: CanvasRenderingContext2D, x: number, y: number, tile: Tile, p: Palette): void {
  const box = (gx: number, gy: number, color: string, w = 1, h = 1): void => {
    px(ctx, x + gx * UNIT, y + gy * UNIT, w * UNIT, h * UNIT, color);
  };
  if (tile.id === "mmart") {
    box(3, 3, p.accent, 6, 6);
    box(4, 5, p.bg, 1, 2);
    box(7, 5, p.bg, 1, 2);
    box(5, 8, p.bg, 3, 1);
  } else if (tile.id === "gear") {
    box(4, 2, p.fg, 4, 1);
    box(4, 9, p.fg, 4, 1);
    box(2, 4, p.fg, 1, 4);
    box(9, 4, p.fg, 1, 4);
    box(4, 4, p.accent, 4, 4);
    box(5, 5, p.bg, 2, 2);
  } else if (tile.id === "star") {
    box(5, 1, p.yellow, 2, 2);
    box(4, 3, p.yellow, 4, 2);
    box(1, 5, p.yellow, 10, 2);
    box(2, 7, p.yellow, 8, 2);
    box(4, 9, p.yellow, 4, 1);
    return; // draw a star without a badge frame
  } else if (tile.id === "diamond") {
    box(5, 1, p.accent, 2, 1);
    box(4, 2, p.accent, 4, 1);
    box(3, 3, p.accent, 6, 1);
    box(2, 4, p.accent, 8, 1);
    box(3, 5, p.accent, 6, 1);
    box(4, 6, p.accent, 4, 1);
    box(5, 7, p.accent, 2, 1);
  } else {
    box(4, 2, p.yellow, 4, 1);
    box(3, 3, p.yellow, 6, 2);
    box(2, 5, p.yellow, 8, 3);
    box(3, 8, p.yellow, 6, 1);
    box(5, 4, p.bg, 2, 2);
    box(4, 9, p.fg, 4, 1);
    box(5, 10, p.fg, 2, 1);
  }
  // The star branch returns early to keep its silhouette clean.
  badge(ctx, x, y, tile.special, p);
}
