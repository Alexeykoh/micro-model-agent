// W3 UI: every closed node kind renders, unknown kinds degrade to a dim line,
// updates replace in place, remove disappears, and tool anchors sit under the
// matching action row.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.ui.unsupported_block": "unsupported block",
    "web.ui.truncated": "truncated",
    "web.code.copy": "copy",
    "web.code.copied": "copied",
    "web.code.copy_failed": "copy failed",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const ui = await import("../src/modules/webui/assets/js/feed/ui-block.js");

interface Block {
  schema: 1;
  id: string;
  sessionId: string;
  plugin?: string;
  anchor?: "feed" | { tool: string };
  node: Record<string, unknown>;
  ts?: number;
  truncated?: boolean;
}

function block(node: Record<string, unknown>, over: Partial<Block> = {}): Block {
  return { schema: 1, id: "ub_1", sessionId: "A", plugin: "demo", anchor: "feed", node, ...over };
}

function mountTab(id: string): HTMLElement {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  store.tabs.tabs.push({ id, kind: "session", feed: feed as HTMLElement });
  return feed as HTMLElement;
}

beforeEach(() => {
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
});

describe("ui_block rendering", () => {
  it("renders text, code, kv, list, table, callout, progress and actions", () => {
    const text = ui.renderUiBlock(block({ kind: "text", text: "plain" }));
    expect(text.textContent).toContain("plain");

    const code = ui.renderUiBlock(block({ kind: "code", text: "x()", lang: "ts" }));
    expect(code.querySelector("pre.ublock-code")?.textContent).toContain("x()");

    const kv = ui.renderUiBlock(block({ kind: "kv", rows: [{ key: "city", value: "Oslo" }] }));
    expect(kv.querySelector(".k")?.textContent).toBe("city");
    expect(kv.querySelector(".v")?.textContent).toBe("Oslo");

    const list = ui.renderUiBlock(
      block({ kind: "list", ordered: true, items: [{ kind: "text", text: "one" }] }),
    );
    expect(list.querySelector("ol.ublock-list li")?.textContent).toContain("one");

    const table = ui.renderUiBlock(
      block({ kind: "table", columns: ["a", "b"], rows: [["1", "2"]] }),
    );
    expect(table.querySelectorAll("th").length).toBe(2);
    expect(table.querySelector("td")?.textContent).toBe("1");

    const callout = ui.renderUiBlock(
      block({ kind: "callout", tone: "warn", title: "Careful", text: "look" }),
    );
    expect(callout.querySelector(".ublock-callout.warn .g")?.textContent).toBe("⚠");
    expect(callout.textContent).toContain("Careful");

    const progress = ui.renderUiBlock(block({ kind: "progress", value: 5, max: 10, label: "half" }));
    expect(progress.querySelector(".bar")?.textContent).toContain("▰");
    expect(progress.textContent).toContain("half");

    const cards = ui.renderUiBlock(
      block({
        kind: "cards",
        columns: 4,
        cards: [
          { icon: "sun", title: "Now", value: "+18°", detail: "clear" },
          { title: "Wind", value: "3 m/s" },
        ],
      }),
    );
    expect(cards.querySelector(".ublock-cards.cols-4")).not.toBeNull();
    expect(cards.querySelectorAll(".ublock-card").length).toBe(2);
    expect(cards.querySelector(".ublock-card svg")).not.toBeNull();
    expect(cards.textContent).toContain("+18°");

    const actions = ui.renderUiBlock(
      block({
        kind: "actions",
        actions: [
          { id: "a", label: "Run", style: "primary" },
          { id: "b", label: "Delete", style: "danger" },
        ],
      }),
    );
    expect(actions.querySelectorAll("button.btn").length).toBe(2);
    expect(actions.querySelector("button.primary")?.textContent).toBe("Run");
    expect(actions.querySelector("button.danger")?.textContent).toBe("Delete");
  });

  it("degrades unknown kinds without breaking the feed", () => {
    const node = ui.renderUiBlock(block({ kind: "future-widget" }));
    expect(node.textContent).toContain("unsupported block");
  });

  it("marks truncated nodes", () => {
    const node = ui.renderUiBlock(block({ kind: "text", text: "x" }, { truncated: true }));
    expect(node.textContent).toContain("truncated");
  });

  it("mounts a tool-anchored block right after its action row", () => {
    const feed = mountTab("A");
    const line = win.document.createElement("div");
    line.className = "act";
    line.dataset.uiAnchor = "t1";
    feed.appendChild(line);
    const tail = win.document.createElement("div");
    feed.appendChild(tail);

    ui.mountUiBlock(feed, block({ kind: "text", text: "under tool" }, { anchor: { tool: "t1" } }));
    expect(line.nextElementSibling?.classList.contains("ublock")).toBe(true);
    expect(tail.previousElementSibling?.classList.contains("ublock")).toBe(true);
  });

  it("keeps the block outside a collapsed step group", () => {
    const feed = mountTab("A");
    const summary = win.document.createElement("div");
    summary.className = "group-sum";
    const detail = win.document.createElement("div");
    detail.className = "group-detail hidden";
    const line = win.document.createElement("div");
    line.className = "act";
    line.dataset.uiAnchor = "t1";
    detail.appendChild(line);
    feed.append(summary, detail);

    ui.mountUiBlock(feed, block({ kind: "text", text: "visible" }, { anchor: { tool: "t1" } }));
    const node = feed.querySelector(".ublock") as HTMLElement;
    expect(node).not.toBeNull();
    expect(node.parentElement).toBe(feed);
    expect(node.previousElementSibling).toBe(detail);
  });

  it("applies SSE add/update/remove idempotently", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({
      sessionId: "A",
      op: "add",
      blockId: "ub_1",
      block: block({ kind: "text", text: "v1" }),
    });
    ui.onUiBlock({
      sessionId: "A",
      op: "add",
      blockId: "ub_1",
      block: block({ kind: "text", text: "v1" }),
    });
    expect(feed.querySelectorAll(".ublock").length).toBe(1);
    expect(feed.textContent).toContain("v1");

    ui.onUiBlock({
      sessionId: "A",
      op: "update",
      blockId: "ub_1",
      block: block({ kind: "text", text: "v2" }),
    });
    expect(feed.querySelectorAll(".ublock").length).toBe(1);
    expect(feed.textContent).toContain("v2");

    ui.onUiBlock({ sessionId: "A", op: "remove", blockId: "ub_1" });
    expect(feed.querySelector(".ublock")).toBeNull();
    // Removing an already-gone block is a no-op.
    expect(() => ui.onUiBlock({ sessionId: "A", op: "remove", blockId: "ub_1" })).not.toThrow();
  });
});
