// Local mirror of the server input queue (fallback for servers that do not
// send the snapshot) and the legacy strip rows built from it.
import { session } from "../store.js";
import type { Dict } from "../core/store/types.js";
import type { StripRow } from "./queue-blocks.js";

/** A queued message: server id (absent for legacy local-only entries) + text. */
export interface PendingMessage {
  id?: string;
  text: string;
  images: string[];
}

function keyOf(tab: Dict | null): string {
  return String((tab && tab.id) ?? "");
}

/** Local mirror of a tab's server-side input queue (text for receipts). */
export function pendingQueue(tab: Dict | null): PendingMessage[] {
  if (!tab) return [];
  if (!Array.isArray(tab.pendingQueue)) tab.pendingQueue = [];
  return tab.pendingQueue as PendingMessage[];
}

/** Records a just-queued message on its tab (called after `202 {queued}`). */
export function enqueuePending(tab: Dict | null, msg: PendingMessage): void {
  if (!tab) return;
  pendingQueue(tab).push(msg);
}

/** Removes a local pending message by server id; false — unknown id. */
export function removePending(tab: Dict | null, id: string): boolean {
  if (!tab || !id) return false;
  const queue = pendingQueue(tab);
  const i = queue.findIndex((m) => m.id === id);
  if (i === -1) return false;
  queue.splice(i, 1);
  return true;
}

/** Replaces the local text of a queued message (after an edit). */
export function updatePendingText(tab: Dict | null, id: string, text: string): boolean {
  const item = id ? pendingQueue(tab).find((m) => m.id === id) : undefined;
  if (!item) return false;
  item.text = text;
  return true;
}

/** Moves a local pending message to the head; false — unknown id. */
export function promotePending(tab: Dict | null, id: string): boolean {
  if (!tab || !id) return false;
  const queue = pendingQueue(tab);
  const i = queue.findIndex((m) => m.id === id);
  if (i === -1) return false;
  const [message] = queue.splice(i, 1);
  queue.unshift(message);
  return true;
}

/** Attachment data URLs this client still holds for a queued id. */
export function localImages(tab: Dict | null, id: string): string[] {
  return pendingQueue(tab).find((m) => m.id === id)?.images || [];
}

/** Legacy rows: server ids + whatever local text this client still has. */
export function legacyRows(tab: Dict): StripRow[] {
  const items = pendingQueue(tab);
  const byId = new Map<string, PendingMessage>();
  for (const item of items) if (item.id) byId.set(item.id, item);
  const key = keyOf(tab);
  const ids = key && Array.isArray(session.queuedIds[key]) ? session.queuedIds[key] : [];
  const used = new Set<string>();
  const rows: StripRow[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    rows.push({ id, text: item ? item.text : "", images: item ? item.images.length : 0, dim: !item });
    used.add(id);
  }
  for (const item of items) {
    if (!item.id) {
      // Local-only entry (no server id yet): show text, no actions.
      rows.push({ id: "", text: item.text, images: item.images.length });
      continue;
    }
    if (!used.has(item.id)) rows.push({ id: item.id, text: item.text, images: item.images.length });
  }
  // Older payloads carried only the count: keep placeholders we cannot address.
  const count = Number(session.queued[key] || 0);
  while (rows.length < count) rows.push({ id: "", text: "", images: 0, dim: true });
  return rows;
}
