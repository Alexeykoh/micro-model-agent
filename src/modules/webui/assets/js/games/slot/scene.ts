// Canvas scene for the virtual slot: blocky cabinet, three reel windows and
// pixel symbols. Colours come from the active theme (same reader as MMART
// flight), so the cabinet follows light/dark and accent changes.
import { drawMascotAt, readPalette } from "../flight/scene.js";
import type { Palette, Phase } from "../flight/world.js";
import { stripAt, type SymbolId } from "./logic.js";

export interface SlotSceneState {
  /** Float strip index sitting on the payline of each reel. */
  positions: readonly number[];
  spinning: boolean;
  win: boolean;
  time: number;
  /** Lever travel, 0 = up, 1 = fully pulled down. */
  pull: number;
  mascotPhase: Phase;
  /** 0 = none, 1 = error, 2 = warning, 3 = sad (random losing animation). */
  loseMood: 0 | 1 | 2 | 3;
}

export const W = 356;
export const H = 196;

const UNIT = 4;
const WIN_W = 76;
const WIN_H = 92;
const WIN_Y = 50;
const WIN_X = [26, 135, 244] as const;
const SYMBOL_H = 72;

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
  if (id === "gear") {
    box(4, 1, p.fg, 4, 1);
    box(1, 4, p.fg, 1, 4);
    box(10, 4, p.fg, 1, 4);
    box(4, 10, p.fg, 4, 1);
    box(3, 3, p.accent, 6, 6);
    box(2, 5, p.accent, 1, 3);
    box(9, 5, p.accent, 1, 3);
    box(5, 5, p.bg, 2, 2);
    return;
  }
  if (id === "star") {
    box(5, 1, p.yellow, 2, 2);
    box(4, 3, p.yellow, 4, 2);
    box(1, 4, p.yellow, 10, 2);
    box(2, 6, p.yellow, 8, 2);
    box(3, 5, p.yellow, 1, 2);
    box(8, 5, p.yellow, 1, 2);
    box(4, 8, p.yellow, 4, 1);
    box(5, 9, p.yellow, 2, 2);
    return;
  }
  if (id === "diamond") {
    for (let row = 0; row < 4; row++) box(4 - row, 1 + row, p.accent, 1 + row * 2, 1);
    for (let row = 0; row < 4; row++) box(1 + row, 5 + row, p.accent, 7 - row * 2, 1);
    return;
  }
  // Light bulb: glass dome and a metal screw base.
  box(4, 1, p.yellow, 4, 1);
  box(3, 2, p.yellow, 6, 2);
  box(2, 4, p.yellow, 8, 3);
  box(3, 7, p.yellow, 6, 1);
  box(5, 3, p.bg, 2, 2);
  box(4, 8, p.fg, 4, 1);
  box(4, 9, p.fg, 4, 1);
  box(5, 10, p.fg, 2, 1);
}

function reel(ctx: CanvasRenderingContext2D, x: number, state: SlotSceneState, i: number, p: Palette): void {
  const cy = WIN_Y + WIN_H / 2;
  const pos = state.positions[i] ?? 0;
  const base = Math.floor(pos);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, WIN_Y, WIN_W, WIN_H);
  ctx.clip();
  px(ctx, x, WIN_Y, WIN_W, WIN_H, p.surface);
  for (let k = base - 2; k <= base + 2; k++) {
    const y = cy + (k - pos) * SYMBOL_H;
    // Only the centred symbol is fully visible at rest; neighbours are
    // clipped out instead of poking through the top/bottom of the window.
    if (y + 24 <= WIN_Y || y - 24 >= WIN_Y + WIN_H) continue;
    if (state.spinning) {
      // Directional smear: a ghost of the previous symbol behind the moving one.
      ctx.globalAlpha = 0.3;
      symbol(ctx, stripAt(k - 1), x + WIN_W / 2, y - 6, p);
      ctx.globalAlpha = 1;
    }
    symbol(ctx, stripAt(k), x + WIN_W / 2, y, p);
  }
  if (state.spinning) {
    ctx.globalAlpha = 0.26;
    for (let y = WIN_Y + ((state.time * 300) % 10); y < WIN_Y + WIN_H; y += 10) {
      px(ctx, x, y, WIN_W, 3, p.bg);
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  px(ctx, x, WIN_Y, WIN_W, 1, p.border);
  px(ctx, x, WIN_Y + WIN_H - 1, WIN_W, 1, p.border);
  px(ctx, x, WIN_Y, 1, WIN_H, p.border);
  px(ctx, x + WIN_W - 1, WIN_Y, 1, WIN_H, p.border);
}

const LEVER_X = 326;
const MASCOT_X = 268;
const MASCOT_Y = 143;
const KNOB_TOP = 92;
const KNOB_TRAVEL = 44;

function knobY(pull: number): number {
  return KNOB_TOP + Math.round(pull * KNOB_TRAVEL);
}

/** Pixel lever; the knob is pushed down by the mascot's weight. */
function lever(ctx: CanvasRenderingContext2D, p: Palette, pull: number): void {
  const y = knobY(pull);
  px(ctx, LEVER_X - 2, y + 10, 4, 152 - y - 10, p.border);
  px(ctx, LEVER_X - 8, y, 16, 12, p.red);
  ctx.globalAlpha = 0.22;
  px(ctx, LEVER_X - 6, y + 2, 12, 3, p.fg);
  ctx.globalAlpha = 1;
  px(ctx, LEVER_X - 10, 148, 20, 6, p.panel);
}

/** MMART hops onto the knob, then rides it down — no arm, just body weight. */
function mascot(ctx: CanvasRenderingContext2D, p: Palette, state: SlotSceneState): void {
  const approach = Math.min(1, state.pull / 0.35);
  let x = MASCOT_X + (LEVER_X - 10 - MASCOT_X) * approach;
  const landingY = KNOB_TOP - 26;
  let y =
    approach < 1
      ? MASCOT_Y - Math.sin((approach * Math.PI) / 2) * (MASCOT_Y - landingY)
      : knobY(state.pull) - 26;
  const mood = state.loseMood === 1 ? "error" : state.loseMood === 2 ? "warning" : state.loseMood === 3 ? "sad" : "ok";
  if (mood === "warning") x += Math.sin(state.time * 34) * 3;
  if (mood === "error") x += Math.sin(state.time * 48) * 2;
  if (mood === "sad") y += 4;
  if (state.spinning) y += Math.sin(state.time * 7) * 3;
  drawMascotAt(ctx, p, x, y, state.mascotPhase, 1.3, false, mood);
}

/** Chase lights and a pulsing frame while the player waits for the reels. */
function waitLights(ctx: CanvasRenderingContext2D, p: Palette, state: SlotSceneState): void {
  if (!state.spinning) return;
  const step = Math.floor(state.time * 12) % 4;
  for (let i = 0; i < 11; i++) {
    const lit = i % 4 === step;
    px(ctx, 22 + i * 29, 39, 10, 3, lit ? p.yellow : p.border);
    px(ctx, 22 + i * 29, H - 23, 10, 3, lit ? p.yellow : p.border);
  }
  ctx.globalAlpha = 0.3 + Math.sin(state.time * 8) * 0.22;
  for (const wx of WIN_X) {
    px(ctx, wx - 4, WIN_Y - 4, WIN_W + 8, 2, p.accent);
    px(ctx, wx - 4, WIN_Y + WIN_H + 2, WIN_W + 8, 2, p.accent);
  }
  ctx.globalAlpha = 1;
}

/** One of three short, randomly chosen losing reactions. */
function loseEffect(ctx: CanvasRenderingContext2D, p: Palette, state: SlotSceneState): void {
  if (!state.loseMood) return;
  if (state.loseMood === 1) {
    ctx.globalAlpha = 0.22 + Math.sin(state.time * 22) * 0.06;
    px(ctx, 4, 4, W - 8, H - 8, p.red);
    ctx.globalAlpha = 1;
  } else if (state.loseMood === 2) {
    px(ctx, 4, 4, W - 8, 3, p.yellow);
    px(ctx, 4, H - 7, W - 8, 3, p.yellow);
  } else {
    ctx.globalAlpha = 0.16;
    px(ctx, 4, 4, W - 8, H - 8, p.bg);
    ctx.globalAlpha = 1;
  }
}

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
  waitLights(ctx, p, state);
  lever(ctx, p, state.pull);
  loseEffect(ctx, p, state);
  // No stripe across the reels: the centred symbol is the result, and a line
  // through it only hid the art. Tiny edge ticks keep the row position readable.
  px(ctx, 18, 89, 4, 2, p.accent);
  px(ctx, W - 22, 89, 4, 2, p.accent);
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
  // MMART is the actor: always the very last layer, never tinted by a flash
  // or crossed by a sparkle. Its mood colours are painted here, on top.
  mascot(ctx, p, state);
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
