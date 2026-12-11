// Аудит 2026-12-11 (MQ2WO9): событие с чужим sessionId не должно попадать
// в live/active ленту. `feedForEventStrict` — null, если вкладки-владельца нет.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.question.placeholder": "answer",
    "web.question.custom": "own answer",
    "web.question.multi_hint": "choose any",
    "web.question.send": "send",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const core = await import("../src/modules/webui/assets/js/feed/core.js");
const stream = await import("../src/modules/webui/assets/js/feed/stream.js");
const turn = await import("../src/modules/webui/assets/js/feed/turn.js");
const question = await import("../src/modules/webui/assets/js/feed/question.js");

function mountTab(id: string): HTMLElement {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  store.tabs.tabs.push({ id, kind: "session", feed });
  return feed as HTMLElement;
}

describe("feedForEventStrict: чужая сессия не подмешивается", () => {
  beforeEach(() => {
    store.tabs.tabs = [];
    store.tabs.activeTabId = null;
    store.tabs.liveTabId = null;
    win.document.getElementById("msgs")?.replaceChildren();
  });

  it("событие без sid остаётся глобальным (live-лента)", () => {
    const a = mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    expect(core.feedForEventStrict(null)).toBe(a);
    expect(core.feedForEventStrict(undefined)).toBe(a);
  });

  it("sid без открытой вкладки → null, не live", () => {
    mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    expect(core.feedForEventStrict("ghost")).toBeNull();
  });

  it("text/reasoning не попадают в активную ленту при чужом sid", () => {
    const a = mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    stream.onText("LEAK-TEXT", "ghost");
    stream.onReasoning("LEAK-THINK", "ghost");
    expect(a.textContent).not.toContain("LEAK-TEXT");
    expect(a.querySelector(".think")).toBeNull();
  });

  it("tool_start/tool_end не рисуются в чужой ленте", () => {
    const a = mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    turn.onToolStart({ toolCallId: "t1", name: "bash", args: {}, sessionId: "ghost" });
    turn.onToolEnd({ toolCallId: "t1", name: "bash", success: true, sessionId: "ghost" });
    expect(a.querySelector(".act")).toBeNull();
    expect(a.textContent).not.toContain("bash");
  });

  it("turn_end/error/question не пишутся в чужую ленту", () => {
    const a = mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    turn.onTurnEnd({ sessionId: "ghost", toolCalls: 3, durationMs: 10 });
    turn.onErrorEvent({ sessionId: "ghost", error: "LEAK-ERR" });
    question.onQuestion({ sessionId: "ghost", id: "q1", text: "LEAK-Q?" });
    expect(a.querySelector(".q")).toBeNull();
    expect(a.querySelector(".errline")).toBeNull();
    expect(a.textContent).not.toContain("LEAK-ERR");
    expect(a.querySelector(".metric")).toBeNull();
  });

  it("событие своей сессии по-прежнему рисуется в её вкладке", () => {
    const a = mountTab("A");
    const b = mountTab("B");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    stream.onText("to-B", "B");
    stream.finishMd(b);
    expect(b.textContent).toContain("to-B");
    expect(a.textContent).not.toContain("to-B");
  });
});

describe("question: focus и ARIA", () => {
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

  beforeEach(() => {
    store.tabs.tabs = [];
    win.document.getElementById("msgs")?.replaceChildren();
    for (const id of ["overlay", "subOverlay", "confirmOverlay"]) {
      win.document.getElementById(id)?.remove();
    }
  });

  it("не крадёт фокус из открытого оверлея", async () => {
    const a = mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    const overlay = win.document.createElement("div");
    overlay.id = "overlay";
    overlay.className = "overlay open";
    win.document.body.appendChild(overlay);
    const probe = win.document.createElement("input");
    overlay.appendChild(probe);
    probe.focus();

    question.onQuestion({ sessionId: "A", id: "q1", text: "answer?" });
    await flush();

    expect(a.querySelector(".q")).not.toBeNull();
    expect(win.document.activeElement).not.toBe(a.querySelector(".qinput"));
    expect(win.document.activeElement).toBe(probe);
  });

  it("фокусирует поле вопроса, когда оверлеев нет", async () => {
    mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    question.onQuestion({ sessionId: "A", id: "q2", text: "answer?" });
    await flush();
    expect(win.document.activeElement?.classList.contains("qinput")).toBe(true);
  });

  it("варианты получают роли radio/checkbox и группу", () => {
    mountTab("A");
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    question.onQuestion({
      sessionId: "A",
      id: "q3",
      text: "pick",
      kind: "choice",
      options: ["one", "two"],
    });
    const opts = win.document.querySelector(".opts") as HTMLElement;
    expect(opts.getAttribute("role")).toBe("group");
    const rows = Array.from(opts.querySelectorAll(".qopt"));
    expect(rows.map((r) => r.getAttribute("role"))).toEqual(["radio", "radio"]);

    question.onQuestion({
      sessionId: "A",
      id: "q4",
      text: "pick many",
      kind: "choice",
      multiple: true,
      options: ["one", "two"],
    });
    const multi = Array.from(win.document.querySelectorAll(".qopt")).slice(-2);
    expect(multi.map((r) => r.getAttribute("role"))).toEqual(["checkbox", "checkbox"]);
  });
});
