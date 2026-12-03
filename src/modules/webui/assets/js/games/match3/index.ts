// Turn loop for match-3. Pure rules live in logic/*, pixels in scene.ts.
// Waves are animated in order, but the board itself is resolved synchronously.
import { t } from "../../i18n.js";
import { arrowStep, cellAt, focusables } from "./input.js";
import { createBoard } from "./logic/board.js";
import { idx, SIZE, type Board, type Coord } from "./logic/types.js";
import { playMove, type Wave } from "./logic/resolve.js";
import { drawScene, H, refreshPalette, W, type Match3Effect } from "./scene.js";
import { playMatch3Sound } from "./sound.js";
import { applyMatch3I18n, buildView, paintMatch3, type Match3View } from "./view.js";

const BEST_KEY = "mma-match3-best";
const MOVES = 20;
const REDUCED =
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const SWAP_MS = REDUCED ? 60 : 180;
const CLEAR_MS = REDUCED ? 60 : 200;
const FALL_MS = REDUCED ? 60 : 220;

type Phase = "idle" | "swap" | "clear" | "fall" | "over";

let view: Match3View | null = null;
let open = false;
let board: Board = [];
let displayBoard: Board = [];
let score = 0;
let movesLeft = MOVES;
let best = 0;
let selected: Coord | null = null;
let cursor: Coord = { r: 3, c: 3 };
let phase: Phase = "idle";
let effect: Match3Effect | null = null;
let effectStart = 0;
let queue: Wave[] = [];
let newBest = false;
let shuffled = false;
let time = 0;
let last = 0;
let raf = 0;
let timers: number[] = [];
let observer: MutationObserver | null = null;
let returnFocus: HTMLElement | null = null;

function loadBest(): number {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    // Storage may be blocked; the best score is a game extra, not a dependency.
    return 0;
  }
}

function saveBest(value: number): void {
  try {
    localStorage.setItem(BEST_KEY, String(value));
  } catch {
    // Private mode: skip persistence, keep playing.
  }
}

function schedule(fn: () => void, ms: number): void {
  timers.push(window.setTimeout(fn, ms));
}

function clearTimers(): void {
  for (const id of timers) window.clearTimeout(id);
  timers = [];
}

function fallCells(wave: Wave): Coord[] {
  const cols = new Set<number>();
  for (const move of wave.moves) cols.add(move.to.c);
  for (const spawn of wave.spawns) cols.add(spawn.at.c);
  return [...cols].map((c) => ({ r: 0, c }));
}

function startWave(wave: Wave): void {
  if (!open || !view) return;
  phase = "clear";
  effect = { kind: "clear", cells: wave.cleared, t: 0, chain: wave.chain };
  effectStart = performance.now();
  playMatch3Sound(wave.chain > 1 ? "combo" : "clear");
  schedule(() => {
    if (!open || !view) return;
    phase = "fall";
    effect = { kind: "fall", cells: fallCells(wave), t: 0, chain: wave.chain };
    effectStart = performance.now();
    playMatch3Sound("fall");
    schedule(() => {
      if (open) startWaveFromQueue();
    }, FALL_MS);
  }, CLEAR_MS);
}

function startWaveFromQueue(): void {
  const wave = queue.shift();
  if (wave) startWave(wave);
  else finishMove();
}

function finishMove(): void {
  if (!open || !view) return;
  phase = movesLeft <= 0 ? "over" : "idle";
  effect = null;
  if (phase === "over") {
    playMatch3Sound("over");
    view.status.textContent = t("web.match3.over");
  } else if (shuffled) {
    view.status.textContent = t("web.match3.shuffle");
  } else if (newBest) {
    view.status.textContent = t("web.match3.new_best");
  } else {
    view.status.textContent = t("web.match3.ready");
  }
}

function tryMove(a: Coord, b: Coord): void {
  if (phase !== "idle" || !view) return;
  const before = [...board];
  const result = playMove(board, a, b, Math.random);
  if (!result.ok) {
    view.status.textContent = t("web.match3.invalid");
    return;
  }
  displayBoard = before.slice();
  displayBoard[idx(a.r, a.c)] = before[idx(b.r, b.c)];
  displayBoard[idx(b.r, b.c)] = before[idx(a.r, a.c)];
  movesLeft -= 1;
  score += result.total;
  if (score > best) {
    best = score;
    saveBest(best);
    newBest = true;
  }
  shuffled = result.shuffled;
  paintMatch3(view, score, movesLeft, best);
  queue = [...result.waves];
  phase = "swap";
  effect = { kind: "swap", cells: [a, b], t: 0, chain: 0 };
  effectStart = performance.now();
  playMatch3Sound("swap");
  schedule(() => {
    if (!open || !view) return;
    displayBoard = [...board];
    startWaveFromQueue();
  }, SWAP_MS);
}

function select(at: Coord): void {
  if (phase !== "idle" || !view) return;
  cursor = at;
  if (!selected) {
    selected = at;
    playMatch3Sound("select");
    return;
  }
  if (selected.r === at.r && selected.c === at.c) {
    selected = null;
    return;
  }
  if (Math.abs(selected.r - at.r) + Math.abs(selected.c - at.c) === 1) {
    const from = selected;
    selected = null;
    tryMove(from, at);
  } else {
    selected = at;
    playMatch3Sound("select");
  }
}

function onPointer(e: PointerEvent): void {
  if (!open || !view) return;
  const at = cellAt(view.canvas, e);
  if (at) select(at);
}

function onKey(e: KeyboardEvent): void {
  if (!open || !view) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeMatch3();
    return;
  }
  if (e.key === "Tab") {
    const items = focusables(view.root);
    const first = items[0] as HTMLElement | undefined;
    const last = items[items.length - 1] as HTMLElement | undefined;
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
    return;
  }
  if (document.activeElement !== view.canvas) return;
  const step = arrowStep(e.key);
  if (step) {
    e.preventDefault();
    cursor = {
      r: Math.min(SIZE - 1, Math.max(0, cursor.r + step.r)),
      c: Math.min(SIZE - 1, Math.max(0, cursor.c + step.c)),
    };
    return;
  }
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    if (!e.repeat) select(cursor);
  }
}

function frame(now: number): void {
  if (!open || !view) return;
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  time += dt;
  if (effect) {
    const span = effect.kind === "swap" ? SWAP_MS : effect.kind === "clear" ? CLEAR_MS : FALL_MS;
    effect = { ...effect, t: Math.min(1, (now - effectStart) / span) };
  }
  const ctx = view.canvas.getContext("2d");
  if (ctx) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (view.canvas.width !== Math.round(W * dpr)) {
      view.canvas.width = Math.round(W * dpr);
      view.canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawScene(ctx, { board: displayBoard, selected, cursor, time, effect, over: phase === "over" });
  }
  raf = requestAnimationFrame(frame);
}

export function openMatch3(): void {
  if (!view) {
    view = buildView({
      onClose: closeMatch3,
      onRestart: () => {
        if (!open) return;
        board = createBoard(Math.random);
        displayBoard = [...board];
        score = 0;
        movesLeft = MOVES;
        selected = null;
        phase = "idle";
        queue = [];
        effect = null;
        paintMatch3(view as Match3View, score, movesLeft, best);
        if (view) view.status.textContent = t("web.match3.ready");
      },
    });
    view.canvas.addEventListener("pointerdown", onPointer);
  }
  applyMatch3I18n(view);
  if (open) {
    view.canvas.focus();
    return;
  }
  board = createBoard(Math.random);
  displayBoard = [...board];
  score = 0;
  movesLeft = MOVES;
  best = loadBest();
  selected = null;
  cursor = { r: 3, c: 3 };
  phase = "idle";
  queue = [];
  effect = null;
  newBest = false;
  shuffled = false;
  refreshPalette();
  paintMatch3(view, score, movesLeft, best);
  view.status.textContent = t("web.match3.ready");
  returnFocus = document.activeElement as HTMLElement | null;
  open = true;
  view.root.hidden = false;
  view.root.classList.add("open");
  document.addEventListener("keydown", onKey, true);
  if (typeof MutationObserver === "function") {
    observer = new MutationObserver(() => refreshPalette());
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }
  last = 0;
  time = 0;
  view.canvas.focus();
  raf = requestAnimationFrame(frame);
}

export function closeMatch3(): void {
  if (!open || !view) return;
  open = false;
  clearTimers();
  cancelAnimationFrame(raf);
  raf = 0;
  document.removeEventListener("keydown", onKey, true);
  observer?.disconnect();
  observer = null;
  view.root.classList.remove("open");
  view.root.hidden = true;
  if (returnFocus && returnFocus.focus) returnFocus.focus();
  returnFocus = null;
}
