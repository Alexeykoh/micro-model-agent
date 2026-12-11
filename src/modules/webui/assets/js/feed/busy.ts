// In-feed turn bookkeeping and read-only run folding. Extracted from `core.ts`;
// consumed by the stream/turn clusters and re-exported by `feed.js`.
//
// The live "thinking" status is NOT drawn here: the feed used to add its own
// `.busy` row (mini MMART + phase label + ticking seconds), duplicating the
// activity rail above the composer and the composer mascot. The single visible
// indicator lives in the input area; the feed only starts the shared turn clock
// and folds finished steps.
import { streamStateFor } from "../store.js";
import type { FeedStreamState } from "../store.js";
import { foldRun } from "./activity-group.js";
import { activityStart } from "../core/activity.js";
import { liveFeed, sessionIdForFeed } from "./core.js";

export function clearBusy(feed?: HTMLElement | null): void {
  feed = feed || liveFeed();
  if (!feed) return;
  // Older builds rendered a `.busy` row; drop a stale one if a feed still has it.
  const line = feed.querySelector(".busy");
  if (line) line.remove();
}

// Called right after a successful `/api/message` POST (and on a thinking phase)
// so the shared clock starts during a slow first-run summarization. Rendering
// lives in `rail.ts`; `activityStart` notifies it immediately.
export function showBusy(feed?: HTMLElement | null): void {
  feed = feed || liveFeed();
  if (!feed) return;
  activityStart(sessionIdForFeed(feed));
}

// Отложенный показ busy (быстрый первый токен не должен мигать часами).
// Таймер привязан к ленте: turn_end/tab close снимают именно свой, а не
// чужой ход соседней вкладки.
const pendingShow = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

export function scheduleShowBusy(feed?: HTMLElement | null, delayMs = 180): void {
  if (!feed) return;
  clearScheduledShowBusy(feed);
  const timer = setTimeout(() => {
    pendingShow.delete(feed);
    showBusy(feed);
  }, delayMs);
  pendingShow.set(feed, timer);
}

export function clearScheduledShowBusy(feed?: HTMLElement | null): void {
  if (!feed) return;
  const timer = pendingShow.get(feed);
  if (timer === undefined) return;
  clearTimeout(timer);
  pendingShow.delete(feed);
}

/**
 * Close the open step group. The folding itself (summary row, expand/collapse)
 * lives in `activity-group.ts`; this stays the single call site for live turns.
 */
export function flushRun(feed?: HTMLElement | null): void {
  feed = feed || liveFeed();
  if (!feed) return;
  foldRun(feed);
  resetRun(streamStateFor(feed));
}

function resetRun(st: FeedStreamState): void {
  st.runCount = 0;
  st.runFails = 0;
  st.runNodes = [];
  st.runDuration = 0;
}
