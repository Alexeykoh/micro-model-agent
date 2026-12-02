// Pinned queue strip rendering: server snapshot when present, legacy mirror
// otherwise. Kept out of `queue.ts` (file-size rule) with injected handlers so
// the imports stay acyclic.
import { session } from "../store.js";
import type { QueueItem } from "../core/store/session.js";
import type { Dict } from "../core/store/types.js";
import { legacyRows } from "./queue-legacy.js";
import { stripRow, type QueueHandlers, type StripRow } from "./queue-blocks.js";

export function keyOf(tab: Dict | null): string {
  return String((tab && tab.id) ?? "");
}

/** Server snapshot for a session (`undefined` — not received yet). */
export function snapshotOf(tab: Dict | null): QueueItem[] | undefined {
  const key = keyOf(tab);
  return key ? session.queues[key] : undefined;
}

/** Strip rows: the server snapshot when present, legacy mirror otherwise. */
export function buildRows(tab: Dict): StripRow[] {
  const snapshot = snapshotOf(tab);
  if (snapshot !== undefined) {
    return snapshot
      .filter((i) => i.display === "strip")
      .map((i) => ({ id: i.id, text: i.text, images: i.images }));
  }
  return legacyRows(tab);
}

/** Paints `#queueStrip` for `tab`; handlers are resolved per row by the caller. */
export function paintQueueStrip(
  tab: Dict | null,
  handlers: (id: string, text: string) => QueueHandlers,
): void {
  const stripEl = document.getElementById("queueStrip");
  if (!stripEl) return;
  if (!tab) {
    stripEl.hidden = true;
    stripEl.replaceChildren();
    return;
  }
  const rows = buildRows(tab);
  if (!rows.length) {
    stripEl.hidden = true;
    stripEl.replaceChildren();
    return;
  }
  stripEl.replaceChildren(...rows.map((row, i) => stripRow(row, i + 1, handlers(row.id, row.text))));
  stripEl.hidden = false;
}
