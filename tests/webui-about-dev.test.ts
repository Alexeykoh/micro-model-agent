// Settings → General → "about" must mirror the footer's dev build badge when
// the host state marks a local dev build, and stay unchanged in a release.
import { afterEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom('<section class="panel" data-panel="general"></section>');

const { I18N } = await import("../src/modules/webui/assets/js/i18n.js");
I18N.locale = "en";
I18N.dicts.en = {
  "web.env.dev": "dev",
  "web.env.dev_label": "dev #{id}",
  "web.env.dev_title": "local dev build (running from src/)",
};
const { renderPanel } = await import("../src/modules/webui/assets/js/settings/panels.js");
const { session } = await import("../src/modules/webui/assets/js/store.js");

afterEach(() => {
  session.host = {};
});

describe("settings about card dev badge", () => {
  it("shows dev #hash with the footer tooltip on a dev build", () => {
    session.host = { dev: true, devBuildId: "abc123", version: "0.26.3" };
    renderPanel("general");
    const badge = document.querySelector<HTMLElement>(".dev-badge");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("dev #abc123");
    expect(badge?.title).toContain("dev");
  });

  it("falls back to a plain dev label when the hash is missing", () => {
    session.host = { dev: true };
    renderPanel("general");
    expect(document.querySelector(".dev-badge")?.textContent).toBe("dev");
  });

  it("does not render the badge in a release build", () => {
    session.host = { dev: false, version: "0.26.3" };
    renderPanel("general");
    expect(document.querySelector(".dev-badge")).toBeNull();
  });
});
