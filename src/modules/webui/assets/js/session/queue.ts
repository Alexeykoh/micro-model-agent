// Input queue for `mma web`: pending chat blocks, actions, snapshot sync.
//
// A message sent while a session's turn runs is queued server-side
// (`202 {queued: n, id, display}`). `display:"strip"` pins it above the composer
// until its turn starts; `display:"chat"` also shows it as a pending user block
// in the transcript, which moves into place when the turn actually starts.
// The server owns the queue text (`queue` SSE / `GET /api/queue`); the local
// mirror (`queue-legacy`) is only a fallback for servers without the snapshot.
import { tabs as tabState, session, hooks } from "../store.js";
import type { QueueItem } from "../core/store/session.js";
import type { Dict } from "../core/store/types.js";
import { appendTo, userBlock } from "../feed.js";
import { t } from "../i18n.js";
import { api } from "../api.js";
import { setIndicator } from "../dialog.js";
import { openQueueEdit } from "./queue-edit.js";
import {
  dropEmptyZone,
  findQueuedBlock,
  keepPendingZoneLast,
  markStarted,
  pendingZone,
  queuedBlock,
  setBlockText,
  type QueueHandlers,
} from "./queue-blocks.js";
import {
  enqueuePending,
  localImages,
  pendingQueue,
  promotePending,
  removePending,
  updatePendingText,
  type PendingMessage,
} from "./queue-legacy.js";
import { paintQueueStrip, snapshotOf } from "./queue-strip.js";

export { enqueuePending, promotePending, removePending };
export type { PendingMessage };

/** Server ids whose queue snapshot endpoint is missing (old/daemon server). */
const NO_SNAPSHOT = new Set<string>();

function activeTab(): Dict | null {
  return tabState.tabs.find((x) => x.id === tabState.activeTabId) || null;
}

function tabById(id: string): Dict | null {
  return tabState.tabs.find((x) => x.id === id) || null;
}

function handlersFor(tab: Dict, id: string, text: string): QueueHandlers {
  return {
    run: () => void runAction("start", tab, id),
    cancel: () => void runAction("cancel", tab, id),
    edit: () => {
      openQueueEdit(
        tab,
        id,
        text,
        (_sid, _id, next) => {
          updatePendingText(tab, _id, next);
          renderQueueStrip();
        },
        localImages(tab, id),
      );
    },
  };
}

/** Validates a server snapshot; junk entries are dropped, not rendered. */
function normalizeItems(raw: unknown): QueueItem[] {
  if (!Array.isArray(raw)) return [];
  const out: QueueItem[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const rec = value as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    if (!id) continue;
    out.push({
      id,
      text: typeof rec.text === "string" ? rec.text : "",
      display: rec.display === "chat" ? "chat" : "strip",
      images: typeof rec.images === "number" && rec.images > 0 ? rec.images : 0,
      ts: typeof rec.ts === "number" ? rec.ts : 0,
    });
  }
  return out;
}

/**
 * Applies an SSE `queue` snapshot: stores it, moves/cancels/edits the pending
 * block named by `changedId`, and repaints the strip and the pending zone.
 */
export function applyQueueEvent(d: Dict): void {
  const sid = typeof d.sessionId === "string" ? d.sessionId : "";
  if (!sid) return;
  const items = normalizeItems(d.items);
  const tab = tabById(sid);
  const prev = new Map((session.queues[sid] || []).map((i) => [i.id, i]));
  session.queues[sid] = items;
  const change = typeof d.change === "string" ? d.change : "";
  const changedId = typeof d.changedId === "string" ? d.changedId : "";
  const changed = prev.get(changedId) || items.find((i) => i.id === changedId);
  if (tab) {
    if (change === "start" && changed) startBlock(tab, changed);
    else if (change === "cancel") removeBlock(tab, changedId);
    else if (change === "edit" && changed) {
      const feed = tab.feed as HTMLElement | null;
      const node = feed ? findQueuedBlock(feed, changedId) : null;
      if (node) setBlockText(node, changed.text);
      updatePendingText(tab, changedId, changed.text);
    }
    renderPendingZone(tab);
  }
  if (change === "start" || change === "cancel") removePending(tab, changedId);
  renderQueueStrip();
}

/**
 * Moves the pending block into the transcript when its turn starts (no second
 * block when the message already had one). Strip-only messages get their
 * usual user block here, as before.
 */
function startBlock(tab: Dict, item: QueueItem): void {
  const feed = tab.feed as HTMLElement | null;
  if (!feed) return;
  const existing = findQueuedBlock(feed, item.id);
  if (existing) {
    markStarted(existing);
    appendTo(feed, existing);
  } else {
    appendTo(feed, userBlock(item.text, localImages(tab, item.id)));
  }
  keepPendingZoneLast(feed);
}

function removeBlock(tab: Dict, id: string): void {
  const feed = tab.feed as HTMLElement | null;
  const node = feed ? findQueuedBlock(feed, id) : null;
  node?.remove();
}

/** Renders the pending zone for a tab: one block per `display:"chat"` item. */
export function renderPendingZone(tab: Dict | null): void {
  const feed = tab ? (tab.feed as HTMLElement | null) : null;
  if (!tab || !feed) return;
  const items = (snapshotOf(tab) || []).filter((i) => i.display === "chat");
  const existing = feed.querySelector<HTMLElement>(":scope > .pending-zone");
  if (!items.length) {
    if (existing) {
      for (const node of [...existing.querySelectorAll(".u-queued")]) node.remove();
      existing.remove();
    }
    return;
  }
  const zone = existing || pendingZone(feed);
  for (const node of [...zone.querySelectorAll<HTMLElement>(".u-queued")]) {
    const id = node.dataset.queuedId || "";
    if (!items.some((i) => i.id === id)) node.remove();
  }
  for (const item of items) {
    let node = findQueuedBlock(feed, item.id);
    if (!node) node = queuedBlock(item, handlersFor(tab, item.id, item.text), localImages(tab, item.id));
    if (node.parentElement !== zone) zone.appendChild(node);
    else setBlockText(node, item.text);
  }
  keepPendingZoneLast(feed);
  dropEmptyZone(zone);
}

/** Queue action endpoint suffix: cancel removes, start interrupts + promotes. */
type QueueAction = "cancel" | "start";

async function runAction(kind: QueueAction, tab: Dict, id: string): Promise<void> {
  const r = await api<Dict>(`/api/queue/${kind}`, {
    method: "POST",
    body: { sessionId: tab.id, id },
  });
  if (!r.ok) {
    setIndicator(t(kind === "cancel" ? "web.queue.cancel_failed" : "web.queue.start_failed"), true);
    return;
  }
  // With a snapshot the server's `queue` event owns the transition; the local
  // optimistic effect is only for the legacy mirror (no snapshot yet).
  if (snapshotOf(tab) === undefined) {
    if (kind === "cancel") {
      removePending(tab, id);
      const key = String(tab.id ?? "");
      if (key && session.queued[key]) {
        session.queued[key] -= 1;
        if (session.queued[key] <= 0) delete session.queued[key];
      }
    } else if (r.data?.started === true) {
      const queue = pendingQueue(tab);
      const i = queue.findIndex((m) => m.id === id);
      const item = i === -1 ? undefined : queue.splice(i, 1)[0];
      if (item) appendTo(tab.feed as HTMLElement, userBlock(item.text, item.images));
    } else {
      promotePending(tab, id);
    }
  }
  renderQueueStrip();
}

/** Renders the pinned queue strip for the active tab. */
export function renderQueueStrip(): void {
  const tab = activeTab();
  paintQueueStrip(tab, (id, text) => (tab ? handlersFor(tab, id, text) : nullHandlers));
}

/** No-op handlers for rows without a server id (placeholders). */
const nullHandlers: QueueHandlers = { run: () => {}, cancel: () => {}, edit: () => {} };

/**
 * Moves the head of a session's legacy local queue into its transcript on
 * `turn_end`. With a server snapshot the `queue` event owns this transition.
 */
export function drainQueuedTurn(sessionId?: string | null): void {
  if (!sessionId) return;
  const tab = tabById(sessionId);
  if (!tab) return;
  if (snapshotOf(tab) !== undefined) {
    renderQueueStrip();
    return;
  }
  const queue = pendingQueue(tab);
  const key = String(tab.id ?? "");
  const ids = key && Array.isArray(session.queuedIds[key]) ? session.queuedIds[key] : [];
  const headId = ids[0];
  let head: PendingMessage | undefined;
  if (headId) {
    const i = queue.findIndex((m) => m.id === headId);
    if (i !== -1) head = queue.splice(i, 1)[0];
  } else {
    head = queue.shift();
  }
  if (head) appendTo(tab.feed as HTMLElement, userBlock(head.text, head.images));
  renderQueueStrip();
}

/** Fetches the queue snapshot for a tab (boot, tab switch, reconnect, 202). */
export async function loadQueue(tab: Dict | null): Promise<void> {
  const key = String((tab && tab.id) ?? "");
  if (!key || NO_SNAPSHOT.has(key)) return;
  const r = await api<Dict>(`/api/queue?sessionId=${encodeURIComponent(key)}`);
  if (!r.ok) {
    // Old server / daemon adapter: keep the legacy mirror, do not retry forever.
    if (r.status >= 400) NO_SNAPSHOT.add(key);
    return;
  }
  session.queues[key] = normalizeItems(r.data?.items);
  renderQueueStrip();
  renderPendingZone(tab);
}

/** Adds/updates one item in the local snapshot (immediate echo of `202`). */
export function applyLocalQueueItem(tab: Dict | null, item: QueueItem): void {
  const key = String((tab && tab.id) ?? "");
  if (!key) return;
  const items = (session.queues[key] || []).filter((i) => i.id !== item.id);
  session.queues[key] = [...items, item];
}

/** One-shot snapshot fetch when `state` reports a queue we have no text for. */
export function ensureQueueFor(d: Dict): void {
  const counts = (d.queued || {}) as Record<string, unknown>;
  for (const [id, n] of Object.entries(counts)) {
    if (typeof n !== "number" || n <= 0) continue;
    if (session.queues[id] !== undefined || NO_SNAPSHOT.has(id)) continue;
    const tab = tabById(id);
    if (tab) void loadQueue(tab);
  }
}

/**
 * Wraps the existing `afterFeedAppend` hook (activity grouping) so the pending
 * zone always stays after the live turn. Called once from the composition root.
 */
export function initQueueHooks(): void {
  const prev = hooks.afterFeedAppend;
  hooks.afterFeedAppend = (feed, node) => {
    prev?.(feed, node);
    keepPendingZoneLast(feed);
  };
}
