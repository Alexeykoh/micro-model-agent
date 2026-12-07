// Состояние оверлея «играет музыка». Живёт в модуле, а не в классе маскота:
// setFaceState() перезаписывает className целиком на каждом SSE-тике.
let target = 0;
let from = 0;
let startedAt = 0;
let current = 0;

function reduced(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Смена playing. Смена трека при playing === true не перезапускает анимацию. */
export function setNowPlaying(playing: boolean): void {
  const next = playing ? 1 : 0;
  if (next === target) return;
  target = next;
  if (reduced()) {
    current = from = next;
    startedAt = 0;
    return;
  }
  from = current;
  startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Начальное состояние из SSE-приветствия — без анимации. */
export function initNowPlaying(playing: boolean): void {
  target = playing ? 1 : 0;
  current = from = target;
  startedAt = 0;
}

/** Текущее значение 0..1; 320 мс smoothstep. */
export function musicMix(): number {
  if (!startedAt) return current;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const k = Math.min(1, (now - startedAt) / 320);
  current = from + (target - from) * (k * k * (3 - 2 * k));
  if (k >= 1) startedAt = 0;
  return current;
}

/** Фаза ноток; при reduced-motion нотки неподвижны. */
export function notePhase(t: number, i: number): number {
  return reduced() ? 0.35 + i * 0.4 : (t * 0.45 + i * 0.5) % 1;
}
