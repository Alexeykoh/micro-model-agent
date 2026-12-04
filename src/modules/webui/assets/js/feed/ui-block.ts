// Rendering for plugin UI blocks (`mma-web-ui`): a closed set of data nodes
// becomes localized feed chrome. The server normalizes and caps the payload;
// this module only paints it (one path for live SSE and history replay).
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { renderMarkdown } from "../../md.js";
import { api } from "../api.js";
import { openConfirm, setIndicator } from "../dialog.js";
import { appendTo, feedForEvent, insertAfter, mdOpts } from "./core.js";
import { createUiBlockToggle, setUiBlockToggleCount } from "./ui-block-more.js";
import type { Dict } from "../core/store/types.js";

export interface UiBlock {
  schema: 1;
  id: string;
  sessionId: string;
  plugin?: string;
  anchor?: "feed" | { tool: string };
  node: Dict;
  ts?: number;
  truncated?: boolean;
}

const GLYPH: Record<string, string> = { info: "↳", warn: "⚠", error: "✗" };

/**
 * Блоки хода (`deferred: true`) живут здесь до `turn_end`: пользователь не
 * успевает их прочитать по ходу, а они мешают читать промежуточные реплики.
 * Ключ — лента вкладки, чтобы параллельные сессии не смешивались.
 */
const pending = new WeakMap<HTMLElement, Map<string, UiBlock>>();

function pendingFor(feed: HTMLElement): Map<string, UiBlock> {
  let buf = pending.get(feed);
  if (!buf) {
    buf = new Map();
    pending.set(feed, buf);
  }
  return buf;
}

function actionError(status: number): string {
  if (status === 409) return t("web.ui.action_in_flight");
  if (status === 504) return t("web.ui.action_timeout");
  return t("web.ui.action_failed");
}

function runAction(block: UiBlock, actionId: string): void {
  void api("/api/ui/action", {
    method: "POST",
    body: { sessionId: block.sessionId, blockId: block.id, actionId },
  }).then((r) => {
    if (!r.ok) setIndicator(actionError(r.status), true);
  });
}

function actionButton(block: UiBlock, action: Dict): HTMLElement {
  const style = action.style === "primary" || action.style === "danger" ? action.style : "";
  const btn = el("button", "btn" + (style ? " " + style : ""), String(action.label || ""));
  btn.type = "button";
  btn.addEventListener("click", () => {
    const confirm = typeof action.confirm === "string" ? action.confirm : "";
    if (!confirm) {
      runAction(block, String(action.id || ""));
      return;
    }
    openConfirm({ body: confirm, onAccept: () => runAction(block, String(action.id || "")) });
  });
  return btn;
}

function progressText(value: unknown, max: unknown): string {
  const top = Math.max(1, Number(max) || 100);
  const cur = Math.min(top, Math.max(0, Number(value) || 0));
  const width = 20;
  const filled = Math.round((cur / top) * width);
  return "▰".repeat(filled) + "▱".repeat(width - filled);
}

function renderNode(block: UiBlock, node: Dict): HTMLElement {
  switch (node.kind) {
    case "text":
      return el("div", "ublock-line", String(node.text || ""));
    case "markdown": {
      const wrap = el("div", "ublock-md");
      const text = String(node.text || "");
      if (text.trim()) renderMarkdown(wrap, text, mdOpts());
      return wrap;
    }
    case "code": {
      const pre = el("pre", "ublock-code");
      const code = el("code", "", String(node.text || ""));
      if (node.lang) code.className = "lang-" + String(node.lang);
      pre.appendChild(code);
      return pre;
    }
    case "kv": {
      const wrap = el("div", "ublock-kv");
      for (const row of Array.isArray(node.rows) ? node.rows : []) {
        const line = el("div", "ublock-kv-row");
        line.appendChild(el("span", "k", String(row?.key ?? "")));
        line.appendChild(el("span", "v", String(row?.value ?? "")));
        wrap.appendChild(line);
      }
      return wrap;
    }
    case "list": {
      const list = el(node.ordered ? "ol" : "ul", "ublock-list");
      for (const item of Array.isArray(node.items) ? node.items : []) {
        const li = el("li");
        if (item && typeof item === "object") li.appendChild(renderNode(block, item as Dict));
        list.appendChild(li);
      }
      return list;
    }
    case "table": {
      const table = el("table", "ublock-table");
      const thead = el("thead");
      const hr = el("tr");
      for (const col of Array.isArray(node.columns) ? node.columns : []) {
        hr.appendChild(el("th", "", String(col)));
      }
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el("tbody");
      for (const row of Array.isArray(node.rows) ? node.rows : []) {
        const tr = el("tr");
        for (const cell of Array.isArray(row) ? row : []) tr.appendChild(el("td", "", String(cell)));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }
    case "callout": {
      const tone = node.tone === "warn" || node.tone === "error" ? node.tone : "info";
      const line = el("div", "ublock-callout " + tone);
      line.appendChild(el("span", "g", GLYPH[tone] || "↳"));
      if (node.title) line.appendChild(el("span", "ttl", String(node.title)));
      line.appendChild(el("span", "txt", String(node.text || "")));
      return line;
    }
    case "progress": {
      const line = el("div", "ublock-progress");
      line.appendChild(el("span", "bar", progressText(node.value, node.max)));
      if (node.label) line.appendChild(el("span", "lab", String(node.label)));
      return line;
    }
    case "cards": {
      const n = node.columns === 2 || node.columns === 4 ? Number(node.columns) : 3;
      const grid = el("div", "ublock-cards cols-" + n);
      const cards = Array.isArray(node.cards) ? node.cards : [];
      cards.forEach((card, i) => {
        if (!card || typeof card !== "object") return;
        const c = card as Dict;
        const box = el("div", "ublock-card" + (c.tone === "warn" || c.tone === "error" ? " " + c.tone : ""));
        box.style.setProperty("--i", String(i));
        if (typeof c.icon === "string" && c.icon) {
          const ico = el("span", "ico");
          ico.appendChild(icon(c.icon, "ublock-ico"));
          box.appendChild(ico);
        }
        box.appendChild(el("span", "ttl", String(c.title || "")));
        if (c.value) box.appendChild(el("span", "val", String(c.value)));
        if (c.detail) box.appendChild(el("span", "det", String(c.detail)));
        grid.appendChild(box);
      });
      return grid;
    }
    case "actions": {
      const row = el("div", "ublock-actions");
      for (const action of Array.isArray(node.actions) ? node.actions : []) {
        if (action && typeof action === "object") row.appendChild(actionButton(block, action as Dict));
      }
      return row;
    }
    default:
      return el("div", "detail", "↳ " + t("web.ui.unsupported_block"));
  }
}

/** Собирает DOM блока; единственная точка отрисовки для live и истории. */
export function renderUiBlock(block: UiBlock): HTMLElement {
  const wrap = el("div", "ublock");
  wrap.dataset.blockId = block.id;
  wrap.appendChild(renderNode(block, block.node));
  if (block.truncated) wrap.appendChild(el("div", "detail", "↳ " + t("web.ui.truncated")));
  return wrap;
}

/**
 * Единственная точка монтирования. `anchor` больше не задаёт позицию: блок —
 * продолжение итогового ответа, поэтому он ставится после `after` (финальный
 * текст) или в конец ленты. Один путь и для SSE, и для истории.
 */
export function mountUiBlock(feed: HTMLElement, block: UiBlock, after?: HTMLElement | null): HTMLElement {
  const node = renderUiBlock(block);
  if (after && after.parentNode === feed) insertAfter(after, node);
  else appendTo(feed, node);
  return node;
}

/**
 * One visible block per turn: the last one by emit order. Earlier blocks stay
 * in the DOM inside a hidden container and are revealed by one toggle.
 */
export function mountUiBlocks(
  feed: HTMLElement,
  blocks: UiBlock[],
  after?: HTMLElement | null,
): void {
  if (!blocks.length) return;
  const primary = mountUiBlock(feed, blocks[blocks.length - 1], after);
  const earlier = blocks.slice(0, -1);
  if (!earlier.length) return;
  const group = createUiBlockToggle(earlier.length);
  insertAfter(primary, group.toggle);
  insertAfter(group.toggle, group.rest);
  for (const block of earlier) group.rest.appendChild(renderUiBlock(block));
}

/**
 * Drain отложенных блоков хода: сразу после финального текста, до actions.
 * Возвращает число показанных блоков — 0 означает, что ответ сворачивать не надо.
 */
export function flushPendingUiBlocks(feed?: HTMLElement | null, after?: HTMLElement | null): number {
  if (!feed) return 0;
  const buf = pending.get(feed);
  if (!buf || !buf.size) return 0;
  pending.delete(feed);
  const blocks = [...buf.values()];
  mountUiBlocks(feed, blocks, after);
  return blocks.length;
}

/** SSE `ui_block`: add/update заменяет блок на месте, remove убирает. */
export function onUiBlock(data: Dict): void {
  const feed = feedForEvent(typeof data.sessionId === "string" ? data.sessionId : undefined);
  if (!feed) return;
  const block = data.block as UiBlock | undefined;
  const id = typeof data.blockId === "string" ? data.blockId : block?.id;
  if (!id) return;
  const existing = feed.querySelector('[data-block-id="' + String(id).replace(/["\\]/g, "") + '"]');
  if (data.op === "remove") {
    pendingFor(feed).delete(id);
    if (!existing) return;
    const sibling = existing.nextElementSibling;
    const toggle = sibling?.classList.contains("ublock-more") ? (sibling as HTMLElement) : null;
    const rest = toggle?.nextElementSibling?.classList.contains("ublock-rest")
      ? (toggle.nextElementSibling as HTMLElement)
      : null;
    if (!toggle || !rest) {
      existing.remove();
      return;
    }
    const next = rest.querySelector(".ublock") as HTMLElement | null;
    if (next) existing.replaceWith(next);
    else existing.remove();
    const left = rest.querySelectorAll(".ublock").length;
    if (toggle.isConnected && left === 0) {
      toggle.remove();
      rest.remove();
    } else if (toggle.isConnected) {
      setUiBlockToggleCount(toggle, rest, left);
    }
    return;
  }
  if (!block) return;
  if (existing) {
    // Уже показанный блок (например, после button action) обновляем на месте.
    existing.replaceWith(renderUiBlock(block));
    return;
  }
  if (data.deferred === true) {
    // Пока ход идёт, блок живёт только в буфере; update/remove применяются
    // к нему идемпотентно по blockId.
    pendingFor(feed).set(id, block);
    return;
  }
  mountUiBlock(feed, block);
}
