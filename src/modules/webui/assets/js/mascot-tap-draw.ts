// Клик по маскоту: кольцо-пульс и частицы. Рисуется в экранных координатах
// вокруг тела; `t` — 1..0 за ~0.55 с.
import type { FaceColors } from "./mascot-types.js";

const PARTICLES = 6;
const DURATION = 0.55;

export function drawTap(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  u: number,
  col: FaceColors,
  t: number,
): void {
  if (t <= 0 || u < 40) return;
  const k = 1 - t; // 0 → 1
  const ease = 1 - (1 - k) * (1 - k);
  const outline = col.isLight ? "rgba(0,0,0,.5)" : "rgba(255,255,255,.5)";
  ctx.save();
  // Кольцо: растёт от тела наружу и гаснет.
  const radius = u * (0.42 + 0.34 * ease);
  ctx.globalAlpha = Math.max(0, 1 - k) * 0.55;
  ctx.lineWidth = Math.max(1.5, u * 0.012 * (1 - k * 0.5));
  ctx.strokeStyle = outline;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = col.accent;
  ctx.lineWidth = Math.max(1, u * 0.008 * (1 - k * 0.5));
  ctx.stroke();

  // Частицы: вылетают по кругу, чуть провисают и гаснут.
  ctx.fillStyle = col.accent;
  for (let i = 0; i < PARTICLES; i++) {
    const angle = (i / PARTICLES) * Math.PI * 2 + 0.35;
    const dist = u * (0.44 + 0.3 * ease + 0.02 * Math.sin(i * 2.1));
    const x = cx + Math.cos(angle) * dist;
    const y = cy + Math.sin(angle) * dist + u * 0.05 * ease * ease; // лёгкое падение
    const size = Math.max(0.8, u * 0.018 * (1 - k));
    ctx.globalAlpha = Math.max(0, 1 - k) * 0.8;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export const TAP_DURATION_S = DURATION;
