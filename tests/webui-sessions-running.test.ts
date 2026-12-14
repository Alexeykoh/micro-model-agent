/**
 * История сессий должна показывать, что в сессии ИДЁТ ход, а не только какая
 * вкладка открыта. Раньше `runningSessionIds` рисовались только в tab-strip:
 * сессия, работающая в фоне/через API, в списке выглядела как обычная.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { setupHappyDom } from "./helpers/happy-dom";

const CSS = readFileSync(
  new URL("../src/modules/webui/assets/styles.css", import.meta.url),
  "utf-8",
);

const win = setupHappyDom(`
  <input id="sessSearch" />
  <div class="h" id="sessActiveHeader"></div><div id="sessActiveList"></div>
  <div class="h" id="sessPinnedHeader"></div><div id="sessPinnedList"></div>
  <div class="h" id="sessRecentHeader"></div><div id="sessRecentList"></div>
  <div id="sessPrune" hidden></div>
`);

const { session } = await import("../src/modules/webui/assets/js/store.js");
const menu = await import("../src/modules/webui/assets/js/session/sessions-menu.js");

function rowFor(id: string): HTMLElement | undefined {
  const rows = [...win.document.querySelectorAll<HTMLElement>(".si-row")];
  return rows.find((r) => r.querySelector(".id")?.textContent === id);
}

describe("sessions list: running marker", () => {
  beforeEach(() => {
    win.localStorage.clear();
    session.activeSessionId = "s1";
    session.sessions = [
      { id: "s1", name: "active", updatedAt: new Date().toISOString() },
      { id: "s2", name: "background run", updatedAt: new Date().toISOString() },
      { id: "s3", name: "idle", updatedAt: new Date().toISOString() },
    ];
    session.runningSessionIds = ["s2"];
    menu.renderSessionsDropdown();
  });

  it("marks a running session that is not the active tab", () => {
    const running = rowFor("s2");
    expect(running?.classList.contains("running")).toBe(true);
    expect(running?.querySelector(".run-dot")).toBeTruthy();
  });

  it("does not mark idle or merely active sessions as running", () => {
    expect(rowFor("s1")?.classList.contains("running")).toBe(false);
    expect(rowFor("s1")?.querySelector(".run-dot")).toBeNull();
    expect(rowFor("s3")?.querySelector(".run-dot")).toBeNull();
  });

  it("labels the running row for assistive tech", () => {
    const label = rowFor("s2")?.querySelector(".dd-row-main")?.getAttribute("aria-label");
    expect(label).toBeTruthy();
    expect(label).not.toBe("background run");
  });

  it("styles the run dot with the shared pulse", () => {
    expect(CSS).toMatch(/\.dd-menu \.run-dot\s*\{[^}]*animation:\s*tabpulse/);
  });
});
