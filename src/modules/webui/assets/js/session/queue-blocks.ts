// DOM builders for the input queue: pinned strip rows and the pending block
// that shows a `display:"chat"` message in the transcript while it waits.
// Kept apart from `queue.ts` (state/events/actions) so each file stays small.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { userBlock } from "../feed.js";
import type { QueueItem } from "../core/store/session.js";

/** Callbacks a rendered row/block needs; wiring lives in `queue.ts`. */
export interface QueueHandlers {
  run: () => void;
  cancel: () => void;
  edit: () => void;
}

/** One strip row: server id, display text and optional attachment count. */
export interface StripRow {
  id: string;
  text: string;
  images: number;
  /** No local text (legacy server): dim the row and disable editing. */
  dim?: boolean;
}

function actionButton(
  cls: string,
  glyph: string,
  label: string,
  onClick: () => void,
): HTMLButtonElement {
  const btn = el("button", `qi-btn ${cls}`, glyph) as HTMLButtonElement;
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return btn;
}

/** Shared action cluster: start now / cancel / edit. */
function actionCluster(h: QueueHandlers): HTMLElement {
  const actions = el("span", "qi-actions");
  actions.append(
    actionButton("qi-run", "▶", t("web.queue.run_now"), h.run),
    actionButton("qi-cancel", "×", t("web.queue.cancel"), h.cancel),
    actionButton("qi-edit", "✎", t("web.queue.edit_title"), h.edit),
  );
  return actions;
}

/** Pinned row for the strip (`display:"strip"`). */
export function stripRow(row: StripRow, position: number, h: QueueHandlers): HTMLElement {
  const line = el("div", "queue-item");
  line.appendChild(el("span", "qi-g", "↳"));
  const textEl = el("span", "qi-text", row.text || t("web.queue.unknown"));
  if (row.dim) {
    textEl.classList.add("qi-dim");
    textEl.title = t("web.queue.no_text");
  }
  line.appendChild(textEl);
  if (row.id) {
    if (!row.dim) line.addEventListener("click", h.edit);
    line.appendChild(actionCluster(h));
  }
  line.appendChild(el("span", "qi-pos", t("web.input.queued", { n: position })));
  return line;
}

/** Pending user block in the transcript (`display:"chat"`). */
export function queuedBlock(item: QueueItem, h: QueueHandlers, images: string[] = []): HTMLElement {
  // Reuse the real user block so the message keeps its attachments and the
  // exact typography once it moves into the transcript.
  const node = userBlock(item.text, images);
  node.classList.add("u-queued");
  node.dataset.queuedId = item.id;
  const bar = el("div", "u-queue-bar");
  bar.appendChild(el("span", "u-queue-chip", t("web.queue.pending")));
  if (item.images > 0) {
    const att = el("span", "u-queue-att", `◧ ${item.images}`);
    att.title = t("web.queue.edit_keep");
    bar.appendChild(att);
  }
  bar.appendChild(actionCluster(h));
  node.appendChild(bar);
  return node;
}

/** Turns a pending block into a normal user message when its turn starts. */
export function markStarted(node: HTMLElement): void {
  node.classList.remove("u-queued");
  node.querySelector(".u-queue-bar")?.remove();
  delete node.dataset.queuedId;
}

/** The pending block for a server id inside `feed`, if any. */
export function findQueuedBlock(feed: HTMLElement, id: string): HTMLElement | null {
  if (!id) return null;
  for (const node of feed.querySelectorAll<HTMLElement>(".u-queued")) {
    if (node.dataset.queuedId === id) return node;
  }
  return null;
}

/** The pending zone container (created lazily; caller decides where to mount). */
export function pendingZone(feed: HTMLElement): HTMLElement {
  const existing = feed.querySelector<HTMLElement>(":scope > .pending-zone");
  if (existing) return existing;
  const zone = el("div", "pending-zone");
  feed.appendChild(zone);
  return zone;
}

/** Keeps the pending zone after the live turn, so a waiting message never
 * splits a streaming answer. No-op when nothing is pending. */
export function keepPendingZoneLast(feed: HTMLElement): void {
  const zone = feed.querySelector<HTMLElement>(":scope > .pending-zone");
  if (zone && feed.lastElementChild !== zone) feed.appendChild(zone);
}

/** Drops the zone when the last pending block left it. */
export function dropEmptyZone(zone: HTMLElement): void {
  if (!zone.querySelector(".u-queued")) zone.remove();
}

/** Replaces the visible text of a pending block (after an edit). */
export function setBlockText(node: HTMLElement, text: string): void {
  const body = node.querySelector(".u-text");
  if (body) body.textContent = text;
}
