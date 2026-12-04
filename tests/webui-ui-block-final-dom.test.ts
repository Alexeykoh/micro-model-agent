// I23JT5: plugin UI blocks are the supplement to the FINAL answer, not live
// step chatter. They stay buffered until `turn_end`, land right after the final
// text, and history replay puts them in the same place.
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
    "web.msg.copy": "copy",
    "web.msg.copy_md": "copy as markdown",
    "web.ui.more_blocks": "{count} blocks",
    "web.ui.more_blocks_one": "{count} block",
    "web.ui.more_blocks_many": "{count} blocks",
    "web.ui.show_answer": "show answer",
    "web.ui.hide_answer": "hide answer",
    "web.action.show": "show",
    "web.action.hide": "hide",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const ui = await import("../src/modules/webui/assets/js/feed/ui-block.js");
const stream = await import("../src/modules/webui/assets/js/feed/stream.js");
const turn = await import("../src/modules/webui/assets/js/feed/turn.js");
const history = await import("../src/modules/webui/assets/js/feed/history.js");

function blk(id: string, text: string): Record<string, unknown> {
  return {
    schema: 1,
    id,
    sessionId: "A",
    plugin: "demo",
    anchor: { tool: "t1" },
    node: { kind: "text", text },
  };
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

describe("ui_block final answer", () => {
  it("hides deferred blocks during the turn and flushes them after final text", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    stream.onText("Final answer", "A");

    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    expect(feed.querySelector(".ublock")).toBeNull();

    turn.onTurnEnd({ sessionId: "A" });
    const md = feed.querySelector(".md") as HTMLElement;
    const primary = md.nextElementSibling as HTMLElement;
    expect(primary.classList.contains("ublock")).toBe(true);
    expect(primary.textContent).toBe("two");
    const toggle = primary.nextElementSibling as HTMLElement;
    expect(toggle.classList.contains("ublock-more")).toBe(true);
    const rest = toggle.nextElementSibling as HTMLElement;
    expect(rest.classList.contains("ublock-rest")).toBe(true);
    expect(rest.querySelector(".ublock")?.textContent).toBe("one");
    expect(rest.nextElementSibling?.classList.contains("msg-actions")).toBe(true);
    // Tool anchor is metadata only: the block is not mounted under the tool row.
    expect(feed.querySelector('[data-ui-anchor="t1"]')).toBeNull();
  });

  it("applies update and remove inside the buffer without rendering", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "v1") });
    ui.onUiBlock({ sessionId: "A", op: "update", blockId: "u1", deferred: true, block: blk("u1", "v2") });
    ui.onUiBlock({ sessionId: "A", op: "remove", blockId: "u1", deferred: true });
    turn.onTurnEnd({ sessionId: "A" });
    expect(feed.querySelector(".ublock")).toBeNull();
  });

  it("renders blocks outside a turn immediately", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: false, block: blk("u1", "now") });
    expect(feed.querySelector(".ublock")?.textContent).toBe("now");
  });

  it("replays journaled blocks after the final answer of their own turn", async () => {
    const feed = mountTab("H");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "q1" },
        { ts: "t2", kind: "tool_call", name: "pft", args: {}, toolCallId: "c1" },
        { ts: "t3", kind: "ui_block", block: blk("u1", "one") },
        { ts: "t4", kind: "assistant", text: "final1" },
        { ts: "t5", kind: "user", text: "q2" },
        { ts: "t6", kind: "tool_call", name: "pft", args: {}, toolCallId: "c2" },
        { ts: "t7", kind: "ui_block", block: blk("u2", "two") },
        { ts: "t8", kind: "assistant", text: "final2" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await history.loadHistory({ id: "H", feed } as never);

    const rows = Array.from(feed.children)
      .filter((n) => n.classList.contains("md") || n.classList.contains("ublock"))
      .map((n) => n.textContent);
    expect(rows).toEqual(["final1", "one", "final2", "two"]);
    expect(feed.querySelectorAll(".md.interim")).toHaveLength(0);
  });

  it("shows only the last block of a turn and keeps the rest behind one toggle", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    stream.onText("Final", "A");
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    const visible = feed.querySelectorAll(".ublock");
    expect(visible).toHaveLength(2);
    expect(visible[0].textContent).toBe("two");
    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    expect(toggle.textContent).toContain("1 block");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const rest = feed.querySelector(".ublock-rest") as HTMLElement;
    expect(rest.classList.contains("hidden")).toBe(true);
    expect(rest.querySelector(".ublock")?.textContent).toBe("one");
  });

  it("reveals and hides the remaining blocks with one toggle", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    const rest = feed.querySelector(".ublock-rest") as HTMLElement;
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(rest.classList.contains("hidden")).toBe(false);
    expect(toggle.textContent).toContain("hide");

    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(rest.classList.contains("hidden")).toBe(true);
    expect(toggle.textContent).toContain("show");
  });

  it("updates a hidden block in place without duplicating it", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    ui.onUiBlock({ sessionId: "A", op: "update", blockId: "u1", deferred: true, block: blk("u1", "updated") });
    const blocks = feed.querySelectorAll(".ublock");
    expect(blocks).toHaveLength(2);
    expect((feed.querySelector(".ublock-rest") as HTMLElement).textContent).toBe("updated");
  });

  it("promotes the last hidden block when the visible one is removed", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });
    ui.onUiBlock({ sessionId: "A", op: "remove", blockId: "u2", deferred: true });

    expect(feed.querySelector("button.ublock-more")).toBeNull();
    expect(feed.querySelector(".ublock-rest")).toBeNull();
    expect((feed.querySelector(".ublock") as HTMLElement).textContent).toBe("one");
  });

  it("collapses a duplicated final answer behind a toggle in the live feed", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    stream.onText("Oslo: +18°, wind 3 m/s", "A");
    ui.onUiBlock({
      sessionId: "A",
      op: "add",
      blockId: "w1",
      deferred: true,
      block: blk("w1", "+18°"),
    });
    turn.onTurnEnd({ sessionId: "A" });

    const md = feed.querySelector(".md") as HTMLElement;
    const btn = md.previousElementSibling as HTMLButtonElement;
    expect(btn.classList.contains("ans-more")).toBe(true);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.textContent).toContain("show answer");
    expect(md.style.display).toBe("none");
    // The text stays in the DOM — copy/markdown and replay can still reach it.
    expect(md.textContent).toContain("Oslo");
    expect(md.nextElementSibling?.classList.contains("ublock")).toBe(true);
    expect(feed.querySelector(".msg-actions")).not.toBeNull();

    btn.click();
    expect(md.style.display).toBe("");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.textContent).toContain("hide answer");
    btn.click();
    expect(md.style.display).toBe("none");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });

  it("leaves the answer alone when the turn has no UI blocks", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    stream.onText("plain answer", "A");
    turn.onTurnEnd({ sessionId: "A" });
    expect(feed.querySelector("button.ans-more")).toBeNull();
    expect((feed.querySelector(".md") as HTMLElement).style.display).not.toBe("none");
  });

  it("collapses and expands a replayed answer after reload", async () => {
    const feed = mountTab("H3");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "q" },
        { ts: "t2", kind: "tool_call", name: "weather", args: {}, toolCallId: "c1" },
        { ts: "t3", kind: "ui_block", block: blk("h1", "+18°") },
        { ts: "t4", kind: "assistant", text: "weather: +18°" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    await history.loadHistory({ id: "H3", feed } as never);

    const md = feed.querySelector(".md") as HTMLElement;
    const btn = md.previousElementSibling as HTMLButtonElement;
    expect(btn.classList.contains("ans-more")).toBe(true);
    expect(md.style.display).toBe("none");
    expect(md.textContent).toContain("+18°");
    btn.click();
    expect(md.style.display).toBe("");
    expect(md.nextElementSibling?.classList.contains("ublock")).toBe(true);
    btn.click();
    expect(md.style.display).toBe("none");
  });

  it("leaves a replayed answer alone when no blocks belong to its turn", async () => {
    const feed = mountTab("H4");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "q" },
        { ts: "t2", kind: "assistant", text: "plain history answer" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    await history.loadHistory({ id: "H4", feed } as never);
    expect(feed.querySelector("button.ans-more")).toBeNull();
    expect((feed.querySelector(".md") as HTMLElement).style.display).not.toBe("none");
  });

  it("replays one visible block with the same toggle after reload", async () => {
    const feed = mountTab("H2");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "q" },
        { ts: "t2", kind: "tool_call", name: "pft", args: {}, toolCallId: "c1" },
        { ts: "t3", kind: "ui_block", block: blk("h1", "one") },
        { ts: "t4", kind: "ui_block", block: blk("h2", "two") },
        { ts: "t5", kind: "assistant", text: "final" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    await history.loadHistory({ id: "H2", feed } as never);

    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent).toContain("1 block");
    expect((feed.querySelector(".ublock-rest .ublock") as HTMLElement).textContent).toBe("one");
    toggle.click();
    expect((feed.querySelector(".ublock-rest") as HTMLElement).classList.contains("hidden")).toBe(false);
  });
});
