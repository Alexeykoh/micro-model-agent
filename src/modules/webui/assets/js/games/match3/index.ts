// Turn loop for match-3. Pure rules live in logic/*, pixels in scene.ts.
// Waves are animated in order, but the board itself is resolved synchronously.
import { t } from "../../i18n.js";
import { arrowStep, cellAt, focusables } from "./input.js";
import { createBoard } from "./logic/board.js";
import { idx, SIZE, type Board, type Coord } from "./logic/types.js";
import { fallColumns, playMove, type Wave } from "./logic/resolve.js";
import { drawScene, H, refreshPalette, W, type MascotMood, type MascotState, type Match3Effect } from "./scene.js";
import { loadBest, saveBest } from "./storage.js";
import { playMatch3Sound } from "./sound.js";
import { clearTimers, schedule } from "./timers.js";
import { applyMatch3I18n, buildView, paintMatch3, type Match3View } from "./view.js";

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
let mascot: MascotState = { mood: "ok", hop: 0 };
let moodUntil = 0;

/** Mascot reacts to a move, then settles back to idle when `ms` elapses. */
function react(mood: MascotMood, hop: number, ms: number): void {
  mascot = { mood, hop };
  moodUntil = performance.now() + ms;
}

function startWave(wave: Wave): void {
  if (!open || !view) return;
  phase = "clear";
  effect = { kind: "clear", cells: wave.cleared, t: 0, chain: wave.chain, wave, source: wave.before };
  effectStart = performance.now();
  if (wave.chain > 1) {
    playMatch3Sound("combo", wave.chain);
    view.status.textContent = t("web.match3.combo_shout", { chain: wave.chain });
    react("ok", 5 + wave.chain * 2, CLEAR_MS + FALL_MS);
  } else {
    playMatch3Sound("clear");
    react("ok", 3 + wave.chain, CLEAR_MS);
  }
  schedule(timers, () => {
    if (!open || !view) return;
    phase = "fall";
    effect = { kind: "fall", cells: fallColumns(wave), t: 0, chain: wave.chain, wave, source: wave.before };
    effectStart = performance.now();
    react("ok", 2, FALL_MS);
    playMatch3Sound("fall");
    schedule(timers, () => {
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
    mascot = { mood: "sad", hop: 0 };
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
    react("warning", 4, 700);
    return;
  }
  displayBoard = [...board];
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
  effect = { kind: "swap", cells: [a, b], t: 0, chain: 0, source: before, swap: { a, b } };
  effectStart = performance.now();
  react("ok", 3, SWAP_MS);
  playMatch3Sound("swap");
  schedule(timers, () => {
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
    react("ok", 2, 220);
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

function frame(): void {
  if (!open || !view) return;
  // rAF's timestamp can have a different origin than performance.now() in
  // embedded browsers; use one clock for effect progress and mood timeouts.
  const now = performance.now();
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  time += dt;
  if (effect) {
    const span = effect.kind === "swap" ? SWAP_MS : effect.kind === "clear" ? CLEAR_MS : FALL_MS;
    effect = { ...effect, t: Math.max(0, Math.min(1, (now - effectStart) / span)) };
  }
  if (phase !== "over" && now > moodUntil) mascot = { mood: "ok", hop: 0 };
  const ctx = view.canvas.getContext("2d");
  if (ctx) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (view.canvas.width !== Math.round(W * dpr)) {
      view.canvas.width = Math.round(W * dpr);
      view.canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawScene(ctx, { board: displayBoard, selected, cursor, time, effect, mascot, over: phase === "over" });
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
        mascot = { mood: "ok", hop: 0 };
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
  mascot = { mood: "ok", hop: 0 };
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
  clearTimers(timers);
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
