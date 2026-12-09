// Match-3 status feedback. A cascade shout must stay on screen long enough to
// read before the final "ready"/"game over" line replaces it.
import { t } from "../../i18n.js";
import { schedule } from "./timers.js";
import type { Match3View } from "./view.js";

export const COMBO_HOLD_MS = 1800;

export interface Combo {
  chain: number;
  startedAt: number;
  until: number;
}
export interface Feedback {
  combo: Combo | null;
  /** Growing id: a new status invalidates a previously scheduled settle. */
  token: number;
}

export function createFeedback(): Feedback {
  return { combo: null, token: 0 };
}

export function resetFeedback(fb: Feedback): void {
  fb.combo = null;
  fb.token += 1;
}

/** Writes a status line immediately and cancels pending settlements. */
export function announce(view: Match3View, fb: Feedback, text: string): void {
  fb.token += 1;
  view.status.textContent = text;
}

export function startCombo(view: Match3View, fb: Feedback, chain: number, now: number): void {
  fb.combo = { chain, startedAt: now, until: now + COMBO_HOLD_MS };
  announce(view, fb, t("web.match3.combo_shout", { chain }));
}

/** 0..1 for a visible combo banner, or null once its hold has elapsed. */
export function comboProgress(fb: Feedback, now: number): number | null {
  const combo = fb.combo;
  if (!combo) return null;
  const left = combo.until - now;
  if (left <= 0) return null;
  return Math.min(1, Math.max(0, 1 - left / (combo.until - combo.startedAt)));
}

/** Milliseconds left before the final status may replace the combo shout. */
export function comboWait(fb: Feedback, now: number): number {
  return Math.max(0, (fb.combo?.until ?? now) - now);
}

/** Settles the status after the combo hold, unless a newer message arrived. */
export function settle(
  view: Match3View,
  fb: Feedback,
  timers: number[],
  text: string,
  now: number,
  onSettled?: () => void,
): void {
  const token = fb.token + 1;
  fb.token = token;
  const apply = (): void => {
    if (fb.token !== token) return;
    view.status.textContent = text;
    onSettled?.();
  };
  const wait = comboWait(fb, now);
  if (wait > 0) schedule(timers, apply, wait);
  else apply();
}
