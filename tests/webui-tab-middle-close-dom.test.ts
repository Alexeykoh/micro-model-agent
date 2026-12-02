// DOM coverage for middle-click tab closing (`session/tabs-strip.ts`): a
// middle click on `.stab` must close the tab through the injected `closeTab`,
// while a left click only activates it. Same harness as the doc-title test —
// `tabs-strip` imports the composer, which captures its nodes on import.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(
  `<div id="msgs" class="msgs"></div><div class="tabstrip" id="tabstrip"></div>` +
    `<div class="composer"><div class="composer-main">` +
    `<button class="attach-btn" id="attachBtn" type="button"></button>` +
    `<textarea id="inp"></textarea>` +
    `<button class="send-btn" id="sendBtn" type="button"></button>` +
    `</div></div><input type="file" id="imgPicker" hidden>`,
);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = { en: {} };

const store = await import("../src/modules/webui/assets/js/store.js");
const strip = await import("../src/modules/webui/assets/js/session/tabs-strip.js");

function mountTab(id: string, name: string, kind = "session"): void {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  store.tabs.tabs.push({ id, name, kind, feed } as never);
}

function stab(index = 0): HTMLElement {
  const tabs = win.document.querySelectorAll<HTMLElement>("#tabstrip .stab");
  const el = tabs[index];
  if (!el) throw new Error(`no tab at ${index}`);
  return el;
}

function mouse(el: HTMLElement, type: string, button: number): MouseEvent {
  const e = new win.MouseEvent(type, { button, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e;
}

let closed: string[] = [];

beforeEach(() => {
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
  closed = [];
  strip.initTabstrip({
    openTab: () => {},
    closeTab: (id) => closed.push(id),
  });
});

describe("middle-click closes a session tab", () => {
  it("auxclick with button 1 closes that tab", () => {
    mountTab("A", "Первый чат");
    mountTab("B", "Второй чат");
    store.tabs.activeTabId = "A";
    strip.renderTabstrip();

    mouse(stab(1), "auxclick", 1);
    expect(closed).toEqual(["B"]);
  });

  it("a left click still only activates, never closes", () => {
    mountTab("A", "Первый чат");
    store.tabs.activeTabId = null;
    strip.renderTabstrip();

    mouse(stab(0), "auxclick", 0);
    mouse(stab(0), "click", 0);
    expect(closed).toEqual([]);
  });

  it("middle click on the close button closes exactly once", () => {
    mountTab("A", "Первый чат");
    store.tabs.activeTabId = "A";
    strip.renderTabstrip();

    const x = stab(0).querySelector<HTMLElement>(".stab-x");
    if (!x) throw new Error("no close button");
    mouse(x, "auxclick", 1);
    expect(closed).toEqual(["A"]);
  });

  it("suppresses the default middle-mousedown action (no autoscroll)", () => {
    mountTab("A", "Первый чат");
    strip.renderTabstrip();

    expect(mouse(stab(0), "mousedown", 1).defaultPrevented).toBe(true);
    expect(mouse(stab(0), "mousedown", 0).defaultPrevented).toBe(false);
  });
});
