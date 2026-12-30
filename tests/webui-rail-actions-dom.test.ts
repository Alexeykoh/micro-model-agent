// Activity rail shows more than a scanner: the current tool with its target
// and live time, plus the recent finished tool trail with outcome and duration.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="msgs" class="msgs"></div>
  <div class="input-area">
    <div class="rail-wrap l-line" id="railWrap">
      <div class="rail-l1">
        <span class="lab"></span><span class="time"></span>
        <span class="st"></span><span class="right"></span>
      </div>
      <div class="rl-track"><div class="rl-fill"></div><div class="rl-notches"></div></div>
      <div class="rail-l2">
        <span class="now" hidden></span>
        <span class="recent" hidden></span>
        <span class="tools"></span><span class="events"></span>
        <span class="last-sep">·</span><span class="last" hidden></span>
      </div>
    </div>
    <div class="selectors"></div>
  </div>
`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.action.thinking": "thinking",
    "web.rail.composing": "composing",
    "web.rail.working": "working",
    "web.rail.no_plan": "no plan",
    "web.rail.step_of": "step {cur}/{total}",
    "web.rail.last": "last:",
    "web.rail.now": "{action} · {time}",
    "web.rail.plus": "+{count}",
    "web.rail.tools_one": "{count} tool",
    "web.rail.tools_many": "{count} tools",
    "web.rail.tools_few": "{count} tools",
    "web.rail.events_one": "{count} event",
    "web.rail.events_many": "{count} events",
    "web.rail.events_few": "{count} events",
    "web.input.esc": "Esc — stop",
    "tool.friendly.read_file": "Reading file",
    "tool.friendly.bash": "Running command",
    "tool.friendly.grep": "Searching content",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const rail = await import("../src/modules/webui/assets/js/rail.js");
const activity = await import("../src/modules/webui/assets/js/core/activity.js");

function mountTab(id: string): void {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  store.tabs.tabs.push({ id, kind: "session", feed });
}

function q(sel: string): HTMLElement {
  return win.document.querySelector(`#railWrap ${sel}`) as HTMLElement;
}

function setup(id: string): void {
  mountTab(id);
  store.session.activeSessionId = id;
  rail.initRail("line");
  rail.setBusy(true);
  activity.activityStart(id);
}

describe("рельс: текущее действие и недавние шаги", () => {
  beforeEach(() => {
    store.tabs.tabs = [];
    store.session.activeSessionId = null;
    store.session.runningSessionIds = [];
    rail.initRail("line");
    rail.setBusy(false);
  });
  afterEach(() => rail.setBusy(false));

  it("показывает запущенный тул с целью и тикающим временем", () => {
    setup("act-1");
    rail.railEvent(
      "tool_start",
      { toolCallId: "c1", name: "read_file", args: { path: "src/rail.ts" }, ts: Date.now() },
      "act-1",
    );
    expect(q(".now").hidden).toBe(false);
    expect(q(".now").textContent).toContain("◇ Reading file · src/rail.ts");
    // Recent trail is empty while the tool is still running.
    expect(q(".recent").hidden).toBe(true);
    expect(q(".last").hidden).toBe(true);
  });

  it("переносит завершённый тул в ленту с результатом и длительностью", () => {
    setup("act-2");
    rail.railEvent(
      "tool_start",
      { toolCallId: "c1", name: "read_file", args: { path: "src/rail.ts" } },
      "act-2",
    );
    rail.railEvent(
      "tool_end",
      { toolCallId: "c1", name: "read_file", success: true, durationMs: 250, output: "ok" },
      "act-2",
    );
    expect(q(".now").hidden).toBe(true);
    expect(q(".recent").hidden).toBe(false);
    const items = q(".recent").querySelectorAll(".ra");
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain("✓ Reading file · src/rail.ts · 250ms");
    expect(q(".last").hidden).toBe(true);
  });

  it("ошибка тула видна с причиной в ленте шагов", () => {
    setup("act-3");
    rail.railEvent(
      "tool_start",
      { toolCallId: "c2", name: "bash", args: { command: "npm test" } },
      "act-3",
    );
    rail.railEvent(
      "tool_end",
      {
        toolCallId: "c2",
        name: "bash",
        success: false,
        durationMs: 1200,
        output: "Error: 2 tests failed\nstack trace",
      },
      "act-3",
    );
    const item = q(".recent").querySelector(".ra") as HTMLElement;
    expect(item.className).toContain("fail");
    expect(item.textContent).toContain("✗ Running command · npm test · 1.2s · Error: 2 tests failed");
    expect(item.title).toContain("npm test");
  });

  it("новый шаг сверху, остальные свёрнуты в +N с полным списком в подсказке", () => {
    setup("act-4");
    for (let i = 0; i < 6; i++) {
      rail.railEvent(
        "tool_start",
        { toolCallId: `c${i}`, name: "grep", args: { pattern: `q${i}` } },
        "act-4",
      );
      rail.railEvent(
        "tool_end",
        { toolCallId: `c${i}`, name: "grep", success: true, durationMs: 10 },
        "act-4",
      );
    }
    const items = q(".recent").querySelectorAll(".ra");
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain("q5");
    expect(q(".recent .ra-more").textContent).toBe("+3");
    expect(q(".recent .ra-more").title).toContain("q2");
    expect(q(".recent .ra-more").title).not.toContain("q1");
  });

  it("параллельные тулы: показывает последний и счётчик остальных", () => {
    setup("act-5");
    rail.railEvent(
      "tool_start",
      { toolCallId: "a", name: "read_file", args: { path: "a.ts" } },
      "act-5",
    );
    rail.railEvent(
      "tool_start",
      { toolCallId: "b", name: "bash", args: { command: "ls" } },
      "act-5",
    );
    expect(q(".now").textContent).toContain("Running command · ls +1");
    rail.railEvent("tool_end", { toolCallId: "b", name: "bash", success: true }, "act-5");
    expect(q(".now").textContent).toContain("Reading file · a.ts");
    expect(q(".now").textContent).not.toContain("+1");
  });

  it("показывает текст текущего шага плана", () => {
    setup("act-6");
    rail.setPlan(
      {
        currentIndex: 1,
        steps: [
          { text: "Read rail", status: "done" },
          { text: "Fix rail", status: "in_progress" },
        ],
      },
      "act-6",
    );
    expect(q(".st").textContent).toBe("step 2/2 · Fix rail");
  });

  it("конец хода очищает ленту шагов, а фоновая сессия не протекает", () => {
    setup("act-7");
    rail.railEvent(
      "tool_start",
      { toolCallId: "bg", name: "bash", args: { command: "sleep 9" } },
      "act-bg",
    );
    expect(q(".now").hidden).toBe(true);
    rail.railEvent(
      "tool_end",
      { toolCallId: "bg", name: "bash", success: true, durationMs: 9000 },
      "act-bg",
    );
    expect(q(".recent").hidden).toBe(true);

    rail.railEvent(
      "tool_start",
      { toolCallId: "own", name: "read_file", args: { path: "x.ts" } },
      "act-7",
    );
    rail.railTurnEnd("act-7");
    rail.setBusy(false);
    rail.setBusy(true);
    expect(q(".now").hidden).toBe(true);
    expect(q(".recent").hidden).toBe(true);
  });
});
