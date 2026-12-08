// A single agent run must collapse into ONE step summary. Two invisible rows
// used to split it: a whitespace-only `text` chunk started a new Markdown block
// (and `flushRun` closed the previous group), and replay treated any `.md` row
// as a boundary even when it had no visible text. Both paths are covered here.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom(`<div id="msgs" class="msgs"><div class="feed" id="feed"></div></div>`);

const { I18N } = await import("../src/modules/webui/assets/js/i18n.js");
const store = await import("../src/modules/webui/assets/js/store.js");
const { foldHistory, syncStepFolding } = await import(
  "../src/modules/webui/assets/js/feed/activity-group.js"
);
const turn = await import("../src/modules/webui/assets/js/feed/turn.js");
const stream = await import("../src/modules/webui/assets/js/feed/stream.js");

I18N.locale = "en";
I18N.dicts = {
  en: {
    "web.action.thinking": "thinking",
    "web.action.show": "show",
    "web.action.hide": "hide",
    "web.group.label": "agent steps",
    "web.group.thoughts_one": "{count} thought",
    "web.group.thoughts_few": "{count} thoughts",
    "web.group.thoughts_many": "{count} thoughts",
    "web.group.reads_one": "{count} read",
    "web.group.reads_few": "{count} reads",
    "web.group.reads_many": "{count} reads",
    "web.turn.tools_one": "{count} tool",
    "web.turn.tools": "{count} tools",
  },
};

const feed = (): HTMLElement => document.getElementById("feed") as HTMLElement;
const el = (cls: string): HTMLElement => {
  const node = document.createElement("div");
  node.className = cls;
  return node;
};
const parts = (): string[] =>
  Array.from(feed().querySelectorAll(".group-sum .parts")).map((p) => p.textContent || "");

/** Point the feed helpers at one live session tab. */
function liveTab(): void {
  (store.tabs as unknown as { tabs: unknown[] }).tabs = [
    { id: "s1", kind: "session", feed: feed() },
  ];
  store.tabs.activeTabId = "s1";
  store.tabs.liveTabId = "s1";
}

function liveTool(id: string, name: string): void {
  turn.onToolStart({ sessionId: "s1", toolCallId: id, name, args: { query: id } });
  turn.onToolEnd({
    sessionId: "s1",
    toolCallId: id,
    name,
    success: true,
    durationMs: 10,
    output: "",
  });
}

describe("one step summary per run", () => {
  it("history replay ignores an empty Markdown row between steps", () => {
    store.settings.config = {};
    feed().replaceChildren();
    const blank = el("md");
    for (const node of [el("think"), el("act recon"), blank, el("think"), el("act recon")]) {
      feed().appendChild(node);
    }

    foldHistory(feed());

    expect(feed().querySelectorAll(".group-sum").length).toBe(1);
    expect(parts()[0]).toBe("2 thoughts · 2 reads");
  });

  it("a whitespace-only text chunk does not split the live run", () => {
    store.settings.config = {};
    feed().replaceChildren();
    liveTab();

    stream.onReasoning("first thought", "s1");
    liveTool("c1", "enable_tools");
    // Providers sometimes stream a bare newline between reasoning and the next
    // tool call: it must not open a Markdown block or close the group.
    stream.onText("\n", "s1");
    stream.onReasoning("second thought", "s1");
    liveTool("c2", "web_search");

    expect(feed().querySelectorAll(".group-sum").length).toBe(1);
    expect(feed().querySelector(".md")).toBeNull();
    expect(parts()[0]).toBe("2 thoughts · 1 read · 1 tool");
  });

  it("history replay ignores a zero-width-only Markdown row between steps", () => {
    store.settings.config = {};
    feed().replaceChildren();
    const blank = el("md");
    blank.textContent = "\u200b\u200d";
    for (const node of [el("think"), el("act recon"), blank, el("think"), el("act recon")]) {
      feed().appendChild(node);
    }

    foldHistory(feed());

    expect(feed().querySelectorAll(".group-sum").length).toBe(1);
    expect(parts()[0]).toBe("2 thoughts · 2 reads");
  });

  it("merges summaries left around neutral chrome rows by a replay pass", () => {
    store.settings.config = {};
    feed().replaceChildren();
    feed().appendChild(el("think"));
    foldHistory(feed());
    expect(feed().querySelectorAll(".group-sum").length).toBe(1);

    // Re-open/re-fold (tab switch, config sync): an invisible status line and a
    // copy row still must not split the same run into a second summary.
    feed().appendChild(el("sysline"));
    feed().appendChild(el("msg-actions"));
    feed().appendChild(el("act recon"));
    foldHistory(feed());

    expect(feed().querySelectorAll(".group-sum").length).toBe(1);
    expect(parts()[0]).toBe("1 thought · 1 read");
    expect(feed().querySelectorAll(".group-detail > *").length).toBe(2);
    // The phantom answer's chrome must be consumed, not parked after the group
    // where it would read as the copy row of the next real answer.
    expect(feed().querySelectorAll(".sysline, .msg-actions").length).toBe(0);
  });

  it("a zero-width answer leaves no phantom markdown/copy row in history", async () => {
    store.settings.config = {};
    feed().replaceChildren();
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "question" },
        { ts: "t2", kind: "assistant", text: "\u200b\u200d" },
        { ts: "t3", kind: "tool_call", toolCallId: "c1", name: "read_file", args: {} },
        { ts: "t4", kind: "tool_result", toolCallId: "c1", tool: "read_file", success: true, duration: 1 },
        { ts: "t5", kind: "assistant", text: "done" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const { loadHistory } = await import("../src/modules/webui/assets/js/feed/history.js");
    await loadHistory({ id: "ZERO_WIDTH_ANSWER", feed: feed() } as never);

    expect(feed().querySelector(".md")).not.toBeNull();
    expect(feed().querySelectorAll(".md").length).toBe(1);
    expect(feed().querySelectorAll(".msg-actions").length).toBe(1);
  });

  it("live reasoning with only zero-width text opens no empty thought card", () => {
    store.settings.config = {};
    feed().replaceChildren();
    liveTab();

    stream.onReasoning("\u200b\u200d ", "s1");

    expect(feed().querySelector(".think")).toBeNull();
    expect(feed().querySelectorAll(".group-sum").length).toBe(0);
  });

  it("re-folds detached tab feeds, not just the mounted one", () => {
    store.settings.config = {};
    feed().replaceChildren();
    const detached = document.createElement("div");
    detached.className = "feed";
    detached.appendChild(el("think"));
    detached.appendChild(el("act recon"));
    (store.tabs as unknown as { tabs: unknown[] }).tabs = [
      { id: "detached", kind: "session", feed: detached },
    ];

    syncStepFolding();

    expect(detached.querySelectorAll(".group-sum").length).toBe(1);
    expect(detached.querySelectorAll(".group-detail > *").length).toBe(2);
  });

  it("history replay skips empty reasoning instead of an empty thought card", async () => {
    store.settings.config = {};
    feed().replaceChildren();
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "question" },
        { ts: "t2", kind: "reasoning", text: "   \u200b" },
        { ts: "t3", kind: "tool_call", toolCallId: "c1", name: "read_file", args: {} },
        { ts: "t4", kind: "plan", text: "Step 1 check not satisfied: file-modified:src/x.ts" },
        { ts: "t5", kind: "tool_result", toolCallId: "c1", tool: "read_file", success: true, duration: 1 },
        { ts: "t6", kind: "assistant", text: "done" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const { loadHistory } = await import("../src/modules/webui/assets/js/feed/history.js");
    await loadHistory({ id: "HR_EMPTY_THINK", feed: feed() } as never);

    expect(feed().querySelector(".think")).toBeNull();
    expect(feed().querySelector(".sysline")).toBeNull();
    expect(feed().querySelectorAll(".group-sum").length).toBe(1);
    expect(parts()[0]).toBe("1 read");
  });

  it("real narration still splits the run into a visible reply and the next steps", () => {
    store.settings.config = {};
    feed().replaceChildren();
    liveTab();

    stream.onReasoning("thought", "s1");
    liveTool("c1", "enable_tools");
    stream.onText("Let me check the docs.", "s1");
    liveTool("c2", "web_search");

    expect(feed().querySelectorAll(".group-sum").length).toBe(2);
    expect(feed().querySelector(".md")?.textContent).toContain("Let me check the docs.");
  });
});
