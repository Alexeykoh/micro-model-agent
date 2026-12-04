// Uncovered web surface: the legacy `chat` send-mode preference and the STOP
// affordance. `chat` was the old "send into the current turn" name; it must
// migrate to `steer` once. In steer mode the primary button keeps its Send
// label/icon, while a dedicated #stopBtn interrupts the running turn; strip
// mode keeps the old primary Stop button.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

// dom.ts and the feed modules capture refs at import time: DOM first.
setupHappyDom();

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
const { t } = i18n;
const { sendMode, setSendMode, initSendMode } = await import(
  "../src/modules/webui/assets/js/session/send-mode.js"
);
const { shouldSteer, steerButton, applyStopAffordance } = await import(
  "../src/modules/webui/assets/js/session/steer-send.js"
);
const store = await import("../src/modules/webui/assets/js/store.js");
const composer = await import("../src/modules/webui/assets/js/session/composer.js");

const KEY = "mma.web.sendMode";
const realFetch = globalThis.fetch;
let posted: Array<{ url: string; body: string }> = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  localStorage.removeItem(KEY);
  document.body.innerHTML = "";
  setSendMode("strip");
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
  store.session.activeSessionId = null;
  store.session.runningSessionIds = [];
  store.session.busy = false;
});

function byId(id: string): HTMLButtonElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} missing`);
  return node as HTMLButtonElement;
}

function mountRunning(id: string): void {
  store.tabs.tabs.push({ id, kind: "session", name: id, feed: document.createElement("div") });
  store.tabs.activeTabId = id;
  store.session.activeSessionId = id;
  store.session.runningSessionIds = [id];
  store.session.busy = true;
}

describe("send-mode preference migration", () => {
  it("migrates legacy `chat` to `steer` and persists the new value", () => {
    localStorage.setItem(KEY, "chat");
    expect(sendMode()).toBe("steer");
    expect(localStorage.getItem(KEY)).toBe("steer");
    // Migration is stable: a second read does not flip back to strip/chat.
    expect(sendMode()).toBe("steer");
  });

  it("honours current values and coerces unknown ones to strip", () => {
    localStorage.setItem(KEY, "strip");
    expect(sendMode()).toBe("strip");
    localStorage.setItem(KEY, "steer");
    expect(sendMode()).toBe("steer");
    localStorage.setItem(KEY, "something-else");
    expect(sendMode()).toBe("strip");
  });

  it("shows the steer label on the toggle after migrating legacy `chat`", () => {
    setupHappyDom('<button id="sendModeBtn"></button>');
    localStorage.setItem(KEY, "chat");
    initSendMode();
    const btn = document.getElementById("sendModeBtn") as HTMLButtonElement;
    expect(btn.textContent).toBe(t("web.input.send_mode_steer_short"));
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.classList.contains("on")).toBe(true);
    // The toggle is still usable after the migration.
    btn.click();
    expect(sendMode()).toBe("strip");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("steer-mode send button", () => {
  it("keeps Send on the PRIMARY button while a session is busy in steer mode", () => {
    setSendMode("steer");
    expect(shouldSteer()).toBe(true);
    const busy = steerButton(true);
    expect(busy.stop).toBe(false);
    expect(busy.label).toBe(t("web.input.send"));
    expect(busy.label).not.toBe(t("web.input.stop"));

    // Strip is the only busy state whose primary button turns into Stop;
    // steering gets a separate #stopBtn instead.
    setSendMode("strip");
    expect(shouldSteer()).toBe(false);
    const stopped = steerButton(true);
    expect(stopped.stop).toBe(true);
    expect(stopped.label).toBe(t("web.input.stop"));
  });

  it("never offers Stop when this session is idle", () => {
    setSendMode("strip");
    expect(steerButton(false)).toEqual({ label: t("web.input.send"), stop: false });
    setSendMode("steer");
    expect(steerButton(false)).toEqual({ label: t("web.input.send"), stop: false });
  });
});

describe("dedicated stop control", () => {
  beforeEach(() => {
    setupHappyDom(`
      <div class="input-area"><div class="composer"><div class="composer-main">
        <textarea id="inp"></textarea>
        <button class="stop-btn" id="stopBtn" type="button" hidden></button>
        <button class="send-btn" id="sendBtn" type="button"></button>
      </div><div class="inp-meta">
        <span id="hintEsc" hidden></span>
        <button class="send-mode-btn" id="sendModeBtn" type="button"></button>
      </div></div></div>
      <div id="msgs" class="msgs"></div><input type="file" id="imgPicker" hidden>
    `);
    i18n.I18N.locale = "en";
    i18n.I18N.dicts = {
      en: {
        "web.input.send": "send",
        "web.input.stop": "stop",
        "web.input.send_mode_strip_short": "queue",
        "web.input.send_mode_steer_short": "into turn",
      },
    };
    posted = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      posted.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    composer.initComposer({
      activeTab: () => store.tabs.tabs.find((x) => x.id === store.tabs.activeTabId) || null,
    });
  });

  it("shows Stop only while the active turn runs in steer mode", () => {
    setSendMode("steer");
    applyStopAffordance(false);
    expect(byId("stopBtn").hidden).toBe(true);

    applyStopAffordance(true);
    const stop = byId("stopBtn");
    expect(stop.hidden).toBe(false);
    expect(stop.title).toBe(t("web.input.stop"));
    expect(stop.getAttribute("aria-label")).toBe(t("web.input.stop"));
    expect(stop.querySelector("svg")).not.toBeNull();
    // Steering keeps Send on the primary button.
    expect(byId("sendBtn").getAttribute("aria-label")).toBe(t("web.input.send"));
    expect(byId("sendBtn").classList.contains("busy")).toBe(false);

    setSendMode("strip");
    applyStopAffordance(true);
    expect(stop.hidden).toBe(true);
    expect(byId("sendBtn").getAttribute("aria-label")).toBe(t("web.input.stop"));
    expect(byId("sendBtn").classList.contains("busy")).toBe(true);
  });

  it("routes a dedicated-stop click to interrupt()", async () => {
    setSendMode("steer");
    mountRunning("stop-A");
    composer.reflectBusy();
    expect(byId("stopBtn").hidden).toBe(false);

    byId("stopBtn").click();
    await Promise.resolve();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe("/api/interrupt");
    expect(JSON.parse(posted[0]?.body || "{}")).toEqual({ sessionId: "stop-A" });
  });

  it("refreshes the affordance on a mid-turn mode toggle", () => {
    setSendMode("steer");
    mountRunning("stop-B");
    composer.reflectBusy();
    expect(byId("stopBtn").hidden).toBe(false);

    byId("sendModeBtn").click();
    expect(sendMode()).toBe("strip");
    expect(byId("stopBtn").hidden).toBe(true);
    expect(byId("sendBtn").getAttribute("aria-label")).toBe(t("web.input.stop"));

    byId("sendModeBtn").click();
    expect(sendMode()).toBe("steer");
    expect(byId("stopBtn").hidden).toBe(false);
    expect(byId("sendBtn").getAttribute("aria-label")).toBe(t("web.input.send"));
  });
});
