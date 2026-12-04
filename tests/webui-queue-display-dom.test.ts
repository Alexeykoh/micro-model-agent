// DTR1CE UI: a `display:"chat"` message lives in the pending zone at the end of
// the feed and moves into the transcript when its turn starts (no duplicate).
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(
  `<div id="msgs" class="msgs"></div><div id="queueStrip" hidden></div><span class="saved" id="saveIndicator"></span>`,
);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.input.queued": "queued · position {n}",
    "web.queue.unknown": "(queued message)",
    "web.queue.no_text": "no local text",
    "web.queue.run_now": "start now",
    "web.queue.cancel": "cancel",
    "web.queue.edit_title": "edit",
    "web.queue.edit_keep": "attachments kept",
    "web.queue.pending": "queued",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const queue = await import("../src/modules/webui/assets/js/session/queue.js");
const blocks = await import("../src/modules/webui/assets/js/session/queue-blocks.js");
const core = await import("../src/modules/webui/assets/js/feed/core.js");

function strip(): HTMLElement {
  return win.document.getElementById("queueStrip") as HTMLElement;
}

function mountTab(id: string): { id: string; kind: string; feed: HTMLElement } {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  const tab = { id, kind: "session", feed: feed as HTMLElement };
  store.tabs.tabs.push(tab);
  return tab;
}

function item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "q1", text: "later", display: "chat", images: 0, ts: 1, ...over };
}

beforeEach(() => {
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
  store.session.queued = {};
  store.session.queuedIds = {};
  store.session.queues = {};
  strip().replaceChildren();
  strip().hidden = true;
});

describe("queue in chat (pending zone)", () => {
  it("renders a chat-displayed message as a pending block, not in the strip", () => {
    mountTab("A");
    store.tabs.activeTabId = "A";
    queue.applyQueueEvent({
      sessionId: "A",
      change: "add",
      changedId: "q1",
      items: [item()],
    });

    const feed = store.tabs.tabs[0].feed;
    const block = feed.querySelector(".pending-zone .u-queued");
    expect(block).not.toBeNull();
    expect(block?.textContent).toContain("later");
    expect(block?.textContent).toContain("queued");
    expect(feed.querySelectorAll(".u-queued").length).toBe(1);
    // Only chat items live in the feed; the strip stays empty.
    expect(strip().hidden).toBe(true);
  });

  it("keeps strip-displayed messages in the pinned strip only", () => {
    mountTab("B");
    store.tabs.activeTabId = "B";
    queue.applyQueueEvent({
      sessionId: "B",
      change: "add",
      changedId: "q1",
      items: [item({ display: "strip" })],
    });

    const feed = store.tabs.tabs[0].feed;
    expect(feed.querySelector(".u-queued")).toBeNull();
    expect(strip().hidden).toBe(false);
    expect(strip().textContent).toContain("later");
    expect(strip().querySelectorAll(".queue-item").length).toBe(1);
  });

  it("moves the pending block into the transcript on start without duplicating", () => {
    mountTab("C");
    store.tabs.activeTabId = "C";
    const feed = store.tabs.tabs[0].feed;
    queue.applyQueueEvent({ sessionId: "C", change: "add", changedId: "q1", items: [item()] });

    queue.applyQueueEvent({ sessionId: "C", change: "start", changedId: "q1", items: [] });

    expect(feed.querySelector(".u-queued")).toBeNull();
    expect(feed.querySelector(".pending-zone")).toBeNull();
    expect(feed.textContent).toContain("later");
    expect(feed.querySelectorAll(".u").length).toBe(1);
  });

  it("adds the usual user block for a strip-only message that starts", () => {
    mountTab("D");
    store.tabs.activeTabId = "D";
    const feed = store.tabs.tabs[0].feed;
    queue.applyQueueEvent({
      sessionId: "D",
      change: "add",
      changedId: "q1",
      items: [item({ display: "strip" })],
    });

    queue.applyQueueEvent({ sessionId: "D", change: "start", changedId: "q1", items: [] });

    expect(feed.textContent).toContain("later");
    expect(feed.querySelectorAll(".u").length).toBe(1);
  });

  it("removes the pending block on cancel (no turn happened)", () => {
    mountTab("E");
    store.tabs.activeTabId = "E";
    const feed = store.tabs.tabs[0].feed;
    queue.applyQueueEvent({ sessionId: "E", change: "add", changedId: "q1", items: [item()] });

    queue.applyQueueEvent({ sessionId: "E", change: "cancel", changedId: "q1", items: [] });

    expect(feed.querySelector(".u-queued")).toBeNull();
    expect(feed.textContent).not.toContain("later");
  });

  it("updates the block text on edit", () => {
    mountTab("F");
    store.tabs.activeTabId = "F";
    const feed = store.tabs.tabs[0].feed;
    queue.applyQueueEvent({ sessionId: "F", change: "add", changedId: "q1", items: [item()] });

    queue.applyQueueEvent({
      sessionId: "F",
      change: "edit",
      changedId: "q1",
      items: [item({ text: "edited" })],
    });

    expect(feed.querySelector(".u-queued .u-text")?.textContent).toBe("edited");
    expect(feed.textContent).not.toContain("later");
  });

  it("keeps the pending zone after rows appended to the feed", () => {
    const feed = win.document.createElement("div");
    feed.className = "feed";
    win.document.body.appendChild(feed);
    const zone = blocks.pendingZone(feed);
    zone.appendChild(
      blocks.queuedBlock(
        { id: "q1", text: "later", display: "chat", images: 0, ts: 1 },
        { run: () => {}, cancel: () => {}, edit: () => {} },
      ),
    );
    feed.appendChild(
      blocks.queuedBlock(
        { id: "q2", text: "second", display: "chat", images: 0, ts: 2 },
        { run: () => {}, cancel: () => {}, edit: () => {} },
      ),
    );

    // A live answer row lands after the zone (streaming) — the hook wrapper is
    // what repairs the order; here the primitive is called directly.
    feed.appendChild(core.userBlock("answer", []));
    expect(feed.lastElementChild).not.toBe(zone);
    blocks.keepPendingZoneLast(feed);
    expect(feed.lastElementChild).toBe(zone);
  });
});
