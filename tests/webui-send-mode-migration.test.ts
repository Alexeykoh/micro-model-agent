// Uncovered web surface: the legacy `chat` send-mode preference and the
// steer-mode send button. `chat` was the old "send into the current turn"
// name; it must migrate to `steer` once, and while steering the composer's
// send button must keep its Send label/icon (not turn into Stop).
import { afterEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

// dom.ts and the feed modules capture refs at import time: DOM first.
setupHappyDom();

const { sendMode, setSendMode, initSendMode } = await import(
  "../src/modules/webui/assets/js/session/send-mode.js"
);
const { shouldSteer, steerButton } = await import(
  "../src/modules/webui/assets/js/session/steer-send.js"
);
const { t } = await import("../src/modules/webui/assets/js/i18n.js");

const KEY = "mma.web.sendMode";

afterEach(() => {
  localStorage.removeItem(KEY);
  document.body.innerHTML = "";
  setSendMode("strip");
});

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
  it("keeps Send (no Stop glyph) while the session is busy in steer mode", () => {
    setSendMode("steer");
    expect(shouldSteer()).toBe(true);
    const busy = steerButton(true);
    expect(busy.stop).toBe(false);
    expect(busy.label).toBe(t("web.input.send"));
    expect(busy.label).not.toBe(t("web.input.stop"));

    // Strip mode is the only busy state that offers Stop.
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
