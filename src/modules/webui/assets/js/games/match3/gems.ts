// Pixel tiles for match-3. Every silhouette lives in the same centred 9×9
// block of 4px pixels, so all five ids sit exactly in the middle of a cell.
import type { Palette } from "../flight/world.js";
import type { Special, Tile } from "./logic/types.js";

const UNIT = 4;
const INSET = 4; // (44 - 9 * 4) / 2

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function badge(ctx: CanvasRenderingContext2D, x: number, y: number, special: Special, p: Palette): void {
  if (special === "lineH") {
    ctx.globalAlpha = 0.75;
    px(ctx, x + 2, y + 20, CELL - 4, 4, p.yellow);
    ctx.globalAlpha = 1;
  } else if (special === "lineV") {
    ctx.globalAlpha = 0.75;
    px(ctx, x + 20, y + 2, 4, CELL - 4, p.yellow);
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
    px(ctx, x + INSET + gx * UNIT, y + INSET + gy * UNIT, w * UNIT, h * UNIT, color);
  };
  if (tile.id === "mmart") {
    box(1, 1, p.accent, 7, 7);
    box(2, 3, p.bg, 1, 2);
    box(6, 3, p.bg, 1, 2);
    box(3, 6, p.bg, 3, 1);
  } else if (tile.id === "gear") {
    box(3, 0, p.fg, 3, 1);
    box(3, 8, p.fg, 3, 1);
    box(0, 3, p.fg, 1, 3);
    box(8, 3, p.fg, 1, 3);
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
    return; // keep the star silhouette clean, no badge frame
  } else if (tile.id === "diamond") {
    box(4, 1, p.accent);
    box(3, 2, p.accent, 3);
    box(2, 3, p.accent, 5);
    box(1, 4, p.accent, 7);
    box(2, 5, p.accent, 5);
    box(3, 6, p.accent, 3);
    box(4, 7, p.accent);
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
  badge(ctx, x, y, tile.special, p);
}
