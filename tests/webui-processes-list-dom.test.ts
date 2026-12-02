// DOM coverage for the sidebar Processes tab: the list must be newest-first
// even if the wire payload is not, and each row must show the start time and
// how long the process has been (or was) running.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Window } from "happy-dom";

const HTML = `
  <aside class="sb" id="sb" data-sid="ses_proc_list">
    <button class="sb-tab" type="button" role="tab" data-tab="processes"></button>
    <div class="sb-pane" id="pane-processes" role="tabpanel">
      <div class="sec"><div class="sec-body" id="processesBody"></div></div>
    </div>
  </aside>`;

const win = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
g.window = win;
g.document = win.document;
g.location = win.location;
g.localStorage = win.localStorage;
win.document.body.innerHTML = HTML;

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
const dict = {
  en: {
    "web.process.status_running": "running",
    "web.process.status_exited": "exited",
    "web.process.status_killed": "stopped",
    "web.process.open_title": "open output",
    "web.process.started_at": "started {time}",
    "web.process.duration": "took {duration}",
  },
};
i18n.I18N.dicts = dict;
i18n.I18N.locale = "en";

const { sb } = await import("../src/modules/webui/assets/js/sidebar/state.js");
const { renderProcesses, sidebarProcessesState } = await import(
  "../src/modules/webui/assets/js/sidebar/processes.js"
);

const originalFetch = g.fetch;

/** Payload deliberately oldest-first: the tab must sort it newest-first. */
function payload(): unknown {
  return {
    processes: [
      {
        id: "proc_old",
        pid: 11,
        command: "old command",
        cwd: "/w",
        status: "exited",
        exitCode: 0,
        startedAt: "2026-12-03T09:00:00.000Z",
        endedAt: "2026-12-03T09:00:02.000Z",
        durationMs: 2000,
        running: false,
      },
      {
        id: "proc_new",
        pid: 22,
        command: "new command",
        cwd: "/w",
        status: "running",
        exitCode: null,
        startedAt: "2026-12-03T10:00:00.000Z",
        endedAt: null,
        durationMs: 65000,
        running: true,
      },
    ],
  };
}

beforeAll(() => {
  g.fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input), "http://localhost/");
    if (url.pathname === "/api/processes") {
      return new Response(JSON.stringify(payload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  };
  sb.el = win.document.getElementById("sb") as unknown as HTMLElement;
  sb.active = "processes";
});

afterAll(() => {
  g.fetch = originalFetch;
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("sidebar processes list", () => {
  it("renders newest first with start time and duration", async () => {
    sidebarProcessesState();
    await flush();
    renderProcesses();

    const rows = win.document.querySelectorAll("#processesBody .sbrun");
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector(".sbrun-task")?.textContent).toBe("new command");
    expect(rows[1].querySelector(".sbrun-task")?.textContent).toBe("old command");

    const timing = rows[0].querySelector(".sbrun-time") as HTMLElement;
    expect(timing.textContent).toMatch(/\d{2}\.\d{2} \d{2}:\d{2}/);
    expect(timing.textContent).toContain("1m 05s");
    expect(rows[1].querySelector(".sbrun-time")?.textContent).toContain("2.0s");
  });
});
