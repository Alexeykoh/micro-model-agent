// Install progress must survive chrome re-renders (SSE reconnect / settings
// refresh): a network break must not flip the button back to plain "Update"
// while the server is still downloading.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom();

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.update.card_title": "Update available — {latest}",
    "web.update.card_sub": "You're on {current}.",
    "web.update.install": "Update",
    "web.update.installing": "Installing…",
    "web.update.downloading_pct": "downloading {pct}% · {done}/{total}",
    "web.update.dismiss": "Dismiss",
    "web.update.failed": "Update failed",
  },
};

const updateState = await import("../src/modules/webui/assets/js/update-state.js");
const { updateCard } = await import("../src/modules/webui/assets/js/feed/update-card.js");
const { applyUpdateEvent, runInstall } = await import(
  "../src/modules/webui/assets/js/update-ui.js"
);

const container = win.document.createElement("div");
win.document.body.appendChild(container);

const noHooks = {
  face: () => {},
  settleIdle: () => {},
  refreshChrome: () => {},
};

const card = (info = updateState.getUpdateInfo()!) => updateCard(info);
const button = () => container.querySelector<HTMLButtonElement>(".upd-btn")!;

describe("update install UI state", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    updateState.setUpdateInfo({ current: "0.3.2", latest: "0.4.0" });
    container.replaceChildren(card());
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("keeps the download label and disabled state when the card is re-rendered", () => {
    applyUpdateEvent(
      {
        phase: "installing",
        progress: { phase: "download", received: 1024, total: 2048 },
      },
      noHooks,
    );
    expect(button().textContent).toContain("downloading 50%");
    expect(button().disabled).toBe(true);

    // A reconnect re-renders the feed/settings chrome with a fresh button.
    container.replaceChildren(card());
    expect(button().textContent).toContain("downloading 50%");
    expect(button().disabled).toBe(true);
  });

  it("does not flip a live install back to Update when the POST response is lost", async () => {
    applyUpdateEvent(
      {
        phase: "installing",
        progress: { phase: "download", received: 1024, total: 2048 },
      },
      noHooks,
    );
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    await runInstall(button());

    expect(button().textContent).toContain("downloading 50%");
    expect(button().disabled).toBe(true);
  });

  it("settles to an enabled Update button after a terminal phase", () => {
    applyUpdateEvent({ phase: "failed", current: "0.3.2", latest: "0.4.0" }, noHooks);
    container.replaceChildren(card());
    expect(button().textContent).toBe("Update");
    expect(button().disabled).toBe(false);
  });

  it("forgets a stale in-flight state when the update fact disappears", () => {
    applyUpdateEvent(
      { phase: "installing", current: "0.3.2", progress: { phase: "download" } },
      noHooks,
    );
    updateState.setUpdateInfo(null);
    expect(updateState.getInstallUi()).toBeNull();
    container.replaceChildren(card({ current: "0.3.2", latest: "0.4.0" }));
    expect(button().disabled).toBe(false);
  });
});
