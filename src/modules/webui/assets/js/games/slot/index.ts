// Game loop for the virtual slot. The mascot pulls the lever first; only then
// do the reels spin. Pure payout rules live in logic.ts, pixels in scene.ts.
import { t } from "../../i18n.js";
import { attachMascot, type MascotHandle } from "../../mascot-canvas.js";
import { START_BALANCE, canSpin, clampBet, payout, spinReels, type SymbolId } from "./logic.js";
import { drawScene, refreshPalette, SYMBOL_ORDER, W, H } from "./scene.js";
import { applySlotI18n, buildView, paintSlot, type SlotView } from "./view.js";

const BALANCE_KEY = "mma-slot-balance";
const PULL_MS = 460;
const STOP_MS = [900, 1240, 1580] as const;
const FINISH_MS = (STOP_MS[2] as number) + 120;

type Phase = "idle" | "pull" | "spin" | "result";

let view: SlotView | null = null;
let mascot: MascotHandle | null = null;
let phase: Phase = "idle";
let open = false;
let balance = 100;
let bet = 1;
let reels: [SymbolId, SymbolId, SymbolId] = ["cherry", "lemon", "diamond"];
let win = 0;
let spinStart = 0;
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
  win = 0;
  reels = spinReels(Math.random);
  balance -= clampBet(bet);
  saveBalance(balance);
  paintSlot(view, balance, bet);
  view.status.textContent = t("web.slot.pull");
  view.mascotWrap.classList.add("pulling");
  view.lever.classList.add("pulled");
  mascot?.setState("run");
  schedule(() => {
    if (!open || !view) return;
    view.mascotWrap.classList.remove("pulling");
    view.lever.classList.remove("pulled");
    view.stage.classList.add("spinning");
    phase = "spin";
    spinStart = Date.now();
    view.status.textContent = t("web.slot.spinning");
    schedule(finish, FINISH_MS);
  }, PULL_MS);
}

function finish(): void {
  if (!open || !view) return;
  phase = "result";
  win = payout(reels, bet);
  view.stage.classList.remove("spinning");
  mascot?.setState(win > 0 ? "done" : "idle");
  if (win > 0) {
    balance += win;
    saveBalance(balance);
    paintSlot(view, balance, bet);
    view.stage.classList.add("won");
    view.status.textContent = t("web.slot.win", { credits: win });
  } else {
    view.status.textContent = t("web.slot.lose");
  }
  schedule(() => {
    if (!open || !view) return;
    view.stage.classList.remove("won");
    mascot?.setState("idle");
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
  const offsets = STOP_MS.map((stop) => Math.min(1, elapsed / stop));
  const spinning = phase === "spin";
  const shown = spinning
    ? (reels.map((_, i) => SYMBOL_ORDER[(Math.floor(elapsed / 70) + i * 2) % SYMBOL_ORDER.length] as SymbolId) as [
        SymbolId,
        SymbolId,
        SymbolId,
      ])
    : reels;
  const ctx = view.canvas.getContext("2d");
  if (ctx) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (view.canvas.width !== Math.round(W * dpr)) {
      view.canvas.width = Math.round(W * dpr);
      view.canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawScene(ctx, { reels: shown, offsets, spinning, win: phase === "result" && win > 0, time });
  }
  raf = requestAnimationFrame(frame);
}

let last = 0;

export function openSlot(): void {
  if (!view) {
    view = buildView({
      onClose: closeSlot,
      onSpin: spin,
      onBet: (delta) => {
        if (phase !== "idle" || !view) return;
        bet = clampBet(bet + delta);
        paintSlot(view, balance, bet);
      },
    });
    mascot = attachMascot(view.mascotCanvas, "idle");
  }
  applySlotI18n(view);
  if (open) {
    view.spin.focus();
    return;
  }
  balance = loadBalance();
  phase = "idle";
  win = 0;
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
  view.root.classList.remove("open");
  view.root.hidden = true;
  if (returnFocus && returnFocus.focus) returnFocus.focus();
  returnFocus = null;
}
