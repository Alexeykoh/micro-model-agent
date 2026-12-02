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
