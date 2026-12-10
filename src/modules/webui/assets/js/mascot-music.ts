// Состояние оверлея «играет музыка» + темп и фаза удара. Живёт в модуле, а не в
// классе маскота: setFaceState() перезаписывает className целиком на каждом SSE-тике.
// Акцентов сильной доли здесь намеренно нет: движение только по ударам.
const FALLBACK_BPM = 96;
const MIN_BPM = 40;
const MAX_BPM = 300;

let target = 0;
let from = 0;
let startedAt = 0;
let current = 0;
let bpm = 0;
let anchorMs = 0;
let anchorPhase = 0;
let bpmCandidate = 0;
let bpmVotes = 0;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function mod(x: number, m: number): number {
  return ((x % m) + m) % m;
}

function reduced(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Темп трека; 0 — неизвестен (нет музыки, детектор не справился). */
export function musicBpm(): number {
  return bpm;
}

/** Фаза удара 0..1 (0 — удар). Без темпа идёт спокойный фолбэк 96 BPM. */
export function beatPhase(at: number = nowMs()): number {
  const period = 60000 / (bpm || FALLBACK_BPM);
  return mod(anchorPhase + (at - anchorMs) / period, 1);
}

/** Один тап — фаза 0 в этот момент: выравнивает маскота с реальным ударом. */
export function tapSync(): void {
  anchorMs = nowMs();
  anchorPhase = 0;
}

/**
 * Смена темпа: фазу удара берём из `phaseMs` (мс с последнего удара у сервера).
 * Мелкие расхождения подтягиваем плавно, без ре-анкора и рывка.
 */
function setTempo(next: number | null | undefined, phaseMs = 0, force = false): void {
  const v = typeof next === "number" && Number.isFinite(next) && next >= MIN_BPM && next <= MAX_BPM
    ? next
    : 0;
  const at = nowMs();
  const prevBpm = bpm;
  const currentPhase = beatPhase(at);

  if (!v) {
    bpm = 0;
    anchorMs = at;
    anchorPhase = 0;
    return;
  }

  const period = 60000 / v;
  const want = mod(phaseMs, period) / period;
  const ratio = prevBpm ? v / prevBpm : 1;
  // Октавный скачок (сервер ошибся вдвое) принимаем только после двух повторов:
  // иначе маскот на секунду переходит на двойную скорость.
  const octave = Math.abs(ratio - 2) < 0.08 || Math.abs(ratio - 0.5) < 0.04;
  if (octave && Math.abs(v - prevBpm) > 2) {
    if (Math.abs(v - bpmCandidate) <= 1) bpmVotes++;
    else {
      bpmCandidate = v;
      bpmVotes = 1;
    }
    if (bpmVotes < 2) return;
  }
  bpmVotes = 0;

  if (force || !prevBpm || Math.abs(v - prevBpm) > 2) {
    bpm = v;
    anchorMs = at;
    anchorPhase = want;
    return;
  }
  // Тот же темп: тянем период плавно, а фазу подправляем маленьким шагом —
  // без порога-перещёлкивания, иначе маскот то ускоряется, то тормозит.
  bpm = prevBpm + (v - prevBpm) * 0.25;
  const err = (((want - currentPhase + 0.5) % 1) + 1) % 1 - 0.5;
  if (Math.abs(err) > 0.02) anchorPhase = mod(anchorPhase + err * 0.3, 1);
}

/** Смена playing. Смена трека при playing === true не перезапускает анимацию. */
export function setNowPlaying(playing: boolean, nextBpm?: number | null, phaseMs = 0): void {
  setTempo(nextBpm, phaseMs);
  const next = playing ? 1 : 0;
  if (next === target) return;
  target = next;
  if (reduced()) {
    current = from = next;
    startedAt = 0;
    return;
  }
  from = current;
  startedAt = nowMs();
}

/** Начальное состояние из SSE-приветствия — без анимации. */
export function initNowPlaying(playing: boolean, nextBpm?: number | null, phaseMs = 0): void {
  bpmCandidate = 0;
  bpmVotes = 0;
  setTempo(nextBpm, phaseMs, true);
  target = playing ? 1 : 0;
  current = from = target;
  startedAt = 0;
}

/** Текущее значение 0..1; 320 мс smoothstep. */
export function musicMix(): number {
  if (!startedAt) return current;
  const now = nowMs();
  const k = Math.min(1, (now - startedAt) / 320);
  current = from + (target - from) * (k * k * (3 - 2 * k));
  if (k >= 1) startedAt = 0;
  return current;
}

/** Фаза ноток: при известном темпе цикл — два удара, вторая нота на такт раньше. */
export function notePhase(t: number, i: number): number {
  if (reduced()) return 0.35 + i * 0.4;
  return bpm ? (beatPhase() * 0.5 + i * 0.5) % 1 : (t * 0.45 + i * 0.5) % 1;
}

/** Состояния, в которых маскот свободен и может качаться. */
export function isRestingFace(state: string): boolean {
  return state === "idle" || state === "queued" || state === "done";
}

export interface Rock {
  rot: number;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

/**
 * Покачивание в такт: `dx/dy` — доли `u`, `rot` — радианы, `sx/sy` — множители.
 * Только гладкие функции фазы (косинус/синус), без ступенек и изломов.
 */
export function musicRock(state: string): Rock {
  const mix = musicMix();
  if (mix <= 0.001 || reduced() || !isRestingFace(state)) {
    return { rot: 0, dx: 0, dy: 0, sx: 1, sy: 1 };
  }
  const w = Math.PI * 2 * beatPhase();
  const dip = 0.5 + 0.5 * Math.cos(w);
  const k = 0.045 * mix;
  return {
    rot: k * 0.62 * Math.sin(w),
    dx: k * 0.1 * Math.sin(w + 0.9),
    dy: k * 0.16 * dip - k * 0.08,
    sx: 1 + k * 0.05 * dip,
    sy: 1 - k * 0.06 * dip,
  };
}
