// Cascade shout drawn on the canvas: a sharp, pulsing "COMBO ×N" plate.
import { t } from "../../i18n.js";
import type { Palette } from "../flight/world.js";

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function drawCombo(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  x: number,
  y: number,
  chain: number,
  progress: number,
  time: number,
): void {
  const label = t("web.match3.combo_shout", { chain }) || `COMBO ×${chain}`;
  const width = Math.max(150, label.length * 11 + 28);
  ctx.save();
  ctx.globalAlpha = 0.9;
  px(ctx, x - width / 2 - 3, y - 18, width + 6, 38, p.bg);
  px(ctx, x - width / 2 - 3, y - 18, width + 6, 3, p.accent);
  px(ctx, x - width / 2 - 3, y + 17, width + 6, 3, p.accent);
  ctx.globalAlpha = 1;
  const pulse = 1 + 0.14 * (1 - progress);
  ctx.translate(x, y + Math.sin(time * 14) * 2);
  ctx.scale(pulse, pulse);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 17px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = p.yellow;
  ctx.fillText(label, 0, 0);
  ctx.fillStyle = p.accent;
  for (let i = 0; i < chain + 2; i++) {
    const sx = -width / 2 + ((i * 29 + Math.floor(time * 60)) % width);
    px(ctx, sx, -25, 3, 3, p.accent);
  }
  ctx.restore();
}
