// Delegation row is a card, not a flat action line: the MMART mascot (the same
// component the top-right grid uses), the localized tool label, the task and a
// live state chip. Guards the three visual variants and live meta updates.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "tool.friendly.subagent": "Subagent task",
    "web.subagent.running": "running",
    "web.subagent.done": "done",
    "web.subagent.failed": "failed",
    "web.subagent.interrupted": "stopped",
    "web.subagents.iters": "{n} iters",
    "web.subagent.expand": "details",
    "web.subagent.collapse": "hide",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const turn = await import("../src/modules/webui/assets/js/feed/turn.js");
const card = await import("../src/modules/webui/assets/js/feed/subagent-card.js");

function mountTab(id: string): HTMLElement {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  store.tabs.tabs.push({ id, feed });
  store.tabs.activeTabId = id;
  return feed as HTMLElement;
}

beforeEach(() => {
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
});

describe("subagent delegation card", () => {
  it("renders the mascot, label, task and state", () => {
    const c = card.buildSubagentCard({ task: "audit the backend", toolCallId: "c1" });
    expect(c.root.classList.contains("srun-card")).toBe(true);
    expect(c.root.dataset.variant).toBe(card.SUBAGENT_CARD_VARIANT);
    expect(c.root.dataset.toolCallId).toBe("c1");
    expect(c.root.querySelector(".srun-face .mdl")).toBeTruthy();
    expect(c.root.querySelector(".srun-card-kicker")?.textContent).toBe("Subagent task");
    expect(c.root.querySelector(".srun-card-task")?.textContent).toBe("audit the backend");
  });

  it("supports three visual variants on one DOM shape", () => {
    for (const variant of ["console", "soft", "bracket"] as const) {
      const c = card.buildSubagentCard({ task: "x", variant });
      expect(c.root.dataset.variant).toBe(variant);
      expect(c.root.querySelector(".srun-card-head")).toBeTruthy();
      expect(c.root.querySelector(".srun-card-foot")).toBeTruthy();
    }
  });

  it("is produced by the live feed for the subagent tool only", () => {
    const feed = mountTab("S");
    turn.onToolStart({
      toolCallId: "c1",
      name: "subagent",
      args: { task: "survey the repo" },
      sessionId: "S",
    });
    expect(feed.querySelector(".srun-card")).toBeTruthy();
    expect(feed.querySelector(".srun-card-task")?.textContent).toBe("survey the repo");

    turn.onToolStart({
      toolCallId: "c2",
      name: "bash",
      args: { command: "ls" },
      sessionId: "S",
    });
    expect(feed.querySelectorAll(".srun-card")).toHaveLength(1);
    expect(feed.querySelectorAll(".act:not(.srun-card)")).toHaveLength(1);
  });

  it("applies live meta to the state chip and footer", () => {
    const c = card.buildSubagentCard({ task: "x" });
    card.applyCardMeta(c.root, {
      runId: "r1",
      status: "done",
      agent: "explore",
      model: "small",
      durationMs: 1500,
      iterations: 2,
    });
    expect(c.root.querySelector(".srun-card-state")?.textContent).toBe("done");
    expect(c.root.querySelector(".srun-card-state")?.getAttribute("data-state")).toBe("done");
    expect(c.root.querySelector(".srun-card-meta")?.textContent).toBe(
      "explore · small · 1.5s · 2 iters",
    );
  });

  it("collapses a long task by default and toggles details without opening the run", () => {
    const c = card.buildSubagentCard({ task: "line one\nline two\nline three" });
    expect(c.root.dataset.expanded).toBe("false");
    const toggle = c.root.querySelector(".srun-card-toggle") as HTMLButtonElement;
    expect(toggle.textContent).toBe("details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    let bubbled = false;
    c.root.addEventListener("click", () => {
      bubbled = true;
    });
    toggle.click();
    expect(bubbled).toBe(false);
    expect(c.root.dataset.expanded).toBe("true");
    expect(toggle.textContent).toBe("hide");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    expect(c.root.dataset.expanded).toBe("false");
    expect(toggle.textContent).toBe("details");
  });

  it("clamps long wrapped task text with a CSS ellipsis and respects newlines", () => {
    const css = readFileSync("src/modules/webui/assets/styles.css", "utf8");
    const task = css.slice(css.indexOf(".act.srun-card .srun-card-task {"), css.indexOf(".act.srun-card .srun-card-task:empty"));
    expect(task).toContain("white-space: pre-wrap;");
    expect(task).toContain("overflow-wrap: anywhere;");
    expect(task).toContain("word-break: break-word;");
    const collapsed = css.slice(css.indexOf('.act.srun-card[data-expanded="false"] .srun-card-task {'), css.indexOf(".act.srun-card .srun-card-task:empty"));
    expect(collapsed).toContain("-webkit-line-clamp: 2;");
    expect(collapsed).toContain("overflow: hidden;");
    expect(collapsed).toContain("text-overflow: ellipsis;");
  });

  it("ignores meta on a non-card row", () => {
    const row = win.document.createElement("div");
    row.className = "act";
    expect(() => card.applyCardMeta(row, { status: "done" })).not.toThrow();
  });
});
