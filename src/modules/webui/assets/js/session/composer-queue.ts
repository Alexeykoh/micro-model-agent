// Applies a `202 {queued}` answer to the feed/store for the composer.
// Extracted from `composer.ts` (file-size rule): the composer keeps the send
// flow, this module keeps the queue-bookkeeping branches.
import type { Dict } from "../core/store/types.js";
import { applyLocalQueueItem, enqueuePending, renderPendingZone, renderQueueStrip } from "./queue.js";

/**
 * Records the just-queued message; returns false when the server did not queue
 * it (started immediately or failed), so the caller keeps its normal flow.
 * `chat` also paints the pending block right away, before the SSE echo.
 */
export function applyQueued(
  tab: Dict | null,
  data: Dict,
  text: string,
  images: string[],
): boolean {
  if (!data.queued) return false;
  const id = typeof data.id === "string" ? data.id : "";
  enqueuePending(tab, { id, text, images });
  if (data.display === "chat" && tab && id) {
    applyLocalQueueItem(tab, {
      id,
      text,
      display: "chat",
      images: images.length,
      ts: Date.now(),
    });
    renderPendingZone(tab);
  }
  renderQueueStrip();
  return true;
}
