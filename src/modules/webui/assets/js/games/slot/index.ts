// Game loop for the virtual slot. The mascot pulls the lever first; only then
// do the reels spin. Pure payout rules live in logic.ts, pixels in scene.ts.
import { t } from "../../i18n.js";
import type { Phase as MascotPhase } from "../flight/world.js";
import { REEL, START_BALANCE, canSpin, clampBet, payout, spinReels, visualTarget, type SymbolId } from "./logic.js";
import { drawScene, refreshPalette, W, H } from "./scene.js";
import { playSlotSound } from "./sound.js";
import { applySlotI18n, buildView, paintSlot, type SlotView } from "./view.js";

const BALANCE_KEY = "mma-slot-balance";
const REDUCED =
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const PULL_MS = REDUCED ? 160 : 460;
const STOP_MS: readonly number[] = REDUCED ? [420, 560, 700] : [900, 1240, 1580];
/** Minimum strip symbols a reel rolls before settling on the result. */
const TRAVEL_MIN = REDUCED ? 6 : 20;
const FINISH_MS = (STOP_MS[2] as number) + 120;

type LoseMood = 0 | 1 | 2 | 3;
const LOSE_KEYS: Record<Exclude<LoseMood, 0>, string> = {
  1: "error",
  2: "warning",
  3: "sad",
};

type Phase = "idle" | "pull" | "spin" | "result";

let view: SlotView | null = null;
let phase: Phase = "idle";
let open = false;
let balance = 100;
let bet = 1;
let reels: [SymbolId, SymbolId, SymbolId] = ["bulb", "diamond", "gear"];
/** Continuous strip positions; never teleported, so no symbol swap on click. */
let roll: number[] = reels.map((s, i) => visualTarget(i, s));
let rollFrom: number[] = [...roll];
let rollTo: number[] = [...roll];
let loseMood: LoseMood = 0;
let win = 0;
let spinStart = 0;
let pullStart = 0;
let raf = 0;
let time = 0;
let timers: number[] = [];
let observer: MutationObserver | null = null;
let returnFocus: HTMLElement | null = null;

function loadBalance(): number {
  try {
    const raw = localStorage.getItem(BALANCE_KEY);
    if (raw === null) return START_BALANCE;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : START_BALANCE;
  } catch {
    return START_BALANCE;
  }
}

function saveBalance(value: number): void {
  try {
    localStorage.setItem(BALANCE_KEY, String(value));
  } catch {
    /* private mode: the balance is a game, not a dependency */
  }
}

function schedule(fn: () => void, ms: number): void {
  timers.push(window.setTimeout(fn, ms));
}

function clearTimers(): void {
  for (const id of timers) window.clearTimeout(id);
  timers = [];
}

function focusables(): HTMLElement[] {
  if (!view) return [];
  return [...view.root.querySelectorAll<HTMLElement>("button:not([disabled])")];
}

function onKey(e: KeyboardEvent): void {
  if (!open || !view) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeSlot();
    return;
  }
  if (e.key === "Tab") {
    const items = focusables();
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
  if (e.key === " " || e.key === "Enter" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) spin();
  }
}

function spin(): void {
  if (phase !== "idle" || !view) return;
  if (!canSpin(balance, bet)) {
    view.status.textContent = t("web.slot.no_credits");
    return;
  }
  phase = "pull";
  pullStart = Date.now();
  playSlotSound("lever");
  win = 0;
  loseMood = 0;
  reels = spinReels(Math.random);
  rollFrom = [...roll];
  rollTo = rollFrom.map((from, i) => {
    const idx = Math.max(0, REEL.indexOf(reels[i] as SymbolId));
    return Math.ceil((from + TRAVEL_MIN) / REEL.length) * REEL.length + idx;
  });
  balance -= clampBet(bet);
  saveBalance(balance);
  paintSlot(view, balance, bet);
  view.status.textContent = t("web.slot.pull");
  schedule(() => {
    if (!open || !view) return;
    view.stage.classList.add("spinning");
    view.root.classList.add("spinning");
    phase = "spin";
    spinStart = Date.now();
    playSlotSound("roll");
    for (const stop of STOP_MS) schedule(() => playSlotSound("stop"), stop);
    view.status.textContent = t("web.slot.spinning");
    schedule(finish, FINISH_MS);
  }, PULL_MS);
}

/** Virtual top-up: no real money, no payment — just a fresh stack of chips. */
function refill(): void {
  if (phase !== "idle" || !view) return;
  balance = START_BALANCE;
  saveBalance(balance);
  paintSlot(view, balance, bet);
  view.status.textContent = t("web.slot.refilled");
  playSlotSound("refill");
}

function finish(): void {
  if (!open || !view) return;
  phase = "result";
  roll = [...rollTo];
  win = payout(reels, bet);
  playSlotSound(win > 0 ? "win" : "lose");
  view.stage.classList.remove("spinning");
  view.root.classList.remove("spinning");
  if (win > 0) {
    loseMood = 0;
    balance += win;
    saveBalance(balance);
    paintSlot(view, balance, bet);
    view.stage.classList.add("won");
    view.status.textContent = t("web.slot.win", { credits: win });
  } else {
    loseMood = (1 + Math.floor(Math.random() * 3)) as LoseMood;
    view.status.textContent = t(`web.slot.lose.${LOSE_KEYS[loseMood as Exclude<LoseMood, 0>]}`);
  }
  schedule(() => {
    if (!open || !view) return;
    view.stage.classList.remove("won");
    loseMood = 0;
    phase = "idle";
    view.status.textContent = t("web.slot.ready");
  }, 1400);
}

function frame(now: number): void {
  if (!open || !view) return;
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  time += dt;
  const elapsed = Date.now() - spinStart;
  const positions = STOP_MS.map((stop, i) => {
    if (phase !== "spin" && phase !== "result") return roll[i] ?? 0;
    const from = rollFrom[i] ?? 0;
    const to = rollTo[i] ?? from;
    const u = Math.min(1, Math.max(0, elapsed / stop));
    // Starts at the reel's current position — no teleport when the lever is hit.
    const pos = from + (to - from) * (1 - Math.pow(1 - u, 3));
    if (u === 1) {
      const since = elapsed - stop;
      return since < 260 ? pos + Math.sin(since / 32) * Math.exp(-since / 90) * 0.32 : pos;
    }
    return pos;
  });
  const spinning = phase === "spin";
  const pullU = Math.min(1, Math.max(0, (Date.now() - pullStart) / PULL_MS));
  const pull = phase === "pull" ? pullU : phase === "spin" ? Math.max(0, 1 - elapsed / 260) : 0;
  const mascotPhase: MascotPhase = phase === "idle" || win > 0 ? "ready" : "playing";
  const ctx = view.canvas.getContext("2d");
  if (ctx) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (view.canvas.width !== Math.round(W * dpr)) {
      view.canvas.width = Math.round(W * dpr);
      view.canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawScene(ctx, {
      positions,
      spinning,
      win: phase === "result" && win > 0,
      time,
      pull,
      mascotPhase,
      loseMood,
    });
  }
  raf = requestAnimationFrame(frame);
}

let last = 0;

export function openSlot(): void {
  if (!view) {
    view = buildView({
      onClose: closeSlot,
      onSpin: spin,
      onRefill: refill,
      onBet: (delta) => {
        if (phase !== "idle" || !view) return;
        bet = clampBet(bet + delta);
        paintSlot(view, balance, bet);
      },
    });
  }
  applySlotI18n(view);
  if (open) {
    view.spin.focus();
    return;
  }
  balance = loadBalance();
  phase = "idle";
  win = 0;
  loseMood = 0;
  bet = clampBet(bet);
  refreshPalette();
  paintSlot(view, balance, bet);
  view.status.textContent = t("web.slot.ready");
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
  view.spin.focus();
  raf = requestAnimationFrame(frame);
}

export function closeSlot(): void {
  if (!open || !view) return;
  open = false;
  clearTimers();
  cancelAnimationFrame(raf);
  raf = 0;
  document.removeEventListener("keydown", onKey, true);
  observer?.disconnect();
  observer = null;
  view.stage.classList.remove("spinning", "won");
  view.root.classList.remove("spinning", "open");
  view.root.hidden = true;
  if (returnFocus && returnFocus.focus) returnFocus.focus();
  returnFocus = null;
}
