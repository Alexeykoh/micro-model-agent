// Наушники и нотки в локальных координатах тела (уже внутри translate/rotate).
import type { FaceColors } from "./mascot-types.js";
import { musicMix, notePhase } from "./mascot-music.js";

export function drawMusicOverlay(
  ctx: CanvasRenderingContext2D,
  bw: number, bh: number, u: number,
  col: FaceColors, time: number,
): void {
  const music = musicMix();
  if (music <= 0.001) return;
  const m = music * music * (3 - 2 * music);
  const cupW = bw * 0.11;
  const cupH = bh * 0.36;
  const cupX = bw / 2 + u * 0.012 + cupW / 2;
  const cupY = -cupH * 0.08;
  const stemTop = -bh / 2 - u * 0.045;
  const stemBottom = cupY - cupH / 2;
  const outline = col.isLight ? "rgba(255,255,255,.9)" : "rgba(0,0,0,.9)";
  ctx.save();
  ctx.globalAlpha = m;
  ctx.translate(0, -u * 0.06 * (1 - m));
  ctx.fillStyle = outline;
  ctx.fillRect(-cupX - cupW / 2 - 1, cupY - cupH / 2 - 1, cupW + 2, cupH + 2);
  ctx.fillRect(cupX - cupW / 2 - 1, cupY - cupH / 2 - 1, cupW + 2, cupH + 2);
  ctx.fillStyle = col.hpCup;
  ctx.fillRect(-cupX - cupW / 2, cupY - cupH / 2, cupW, cupH);
  ctx.fillRect(cupX - cupW / 2, cupY - cupH / 2, cupW, cupH);
  ctx.beginPath();
  ctx.moveTo(-cupX, stemBottom); ctx.lineTo(-cupX, stemTop);
  ctx.moveTo(cupX, stemBottom); ctx.lineTo(cupX, stemTop);
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(1, u * 0.008) + 1.5;
  ctx.stroke();
  ctx.strokeStyle = col.hpStem;
  ctx.lineWidth = Math.max(1, u * 0.008);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-cupX, stemTop); ctx.lineTo(cupX, stemTop);
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(3, u * 0.035) + 2;
  ctx.stroke();
  ctx.strokeStyle = col.hpBand;
  ctx.lineWidth = Math.max(3, u * 0.035);
  ctx.stroke();
  ctx.font = `600 ${Math.round(u * 0.12)}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = col.hpNote;
  for (let i = 0; i < 2; i++) {
    const k = notePhase(time, i);
    ctx.globalAlpha = m * Math.sin(Math.PI * k) * 0.95;
    ctx.fillText(i ? "♫" : "♪", -cupX - u * (0.10 + i * 0.06), cupY - cupH / 2 - k * u * 0.24);
  }
  ctx.restore();
}
