// DOM coverage for the sidebar Processes tab: newest-first order, internal
// scope tabs (all sessions / one session), the running marker, and opening a
// row of another session with that session's id (not the current chat's).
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
    "web.process.exit_code": "exit code {code}",
    "web.processes.empty": "No background processes.",
    "web.processes.loading": "Loading processes…",
    "web.processes.unavailable": "Background processes are not available.",
    "web.processes.scope_all": "All sessions",
    "web.processes.scope_aria": "Filter processes by session",
    "web.processes.session": "session {id}",
    "web.processes.live": "live",
  },
};
i18n.I18N.dicts = dict;
i18n.I18N.locale = "en";

const { sb } = await import("../src/modules/webui/assets/js/sidebar/state.js");
const { renderProcesses, sidebarProcessesState } = await import(
  "../src/modules/webui/assets/js/sidebar/processes.js"
);

const originalFetch = g.fetch;
const processUrls: string[] = [];

/** Payload deliberately oldest-first: the tab must sort it newest-first. */
function payload(): unknown {
  return {
    processes: [
      {
        id: "proc_old",
        pid: 11,
        command: "old command",
        cwd: "/w",
        sessionId: "ses_other",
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
        sessionId: "ses_proc_list",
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
    if (url.pathname === "/api/processes/all" || url.pathname === "/api/processes") {
      return new Response(JSON.stringify(payload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname === "/api/process") {
      processUrls.push(url.pathname + url.search);
      return new Response(JSON.stringify({ process: payload().processes[0] }), {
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

function selectScope(value: string): void {
  const tab = win.document.querySelector<HTMLElement>(`.proc-scope[data-scope="${value}"]`);
  expect(tab).toBeTruthy();
  tab?.click();
}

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
    expect(timing.textContent).toMatch(/\d{2}\.\d{2}(?:\.\d{4})? \d{2}:\d{2}/);
    expect(timing.textContent).toContain("1m 05s");
    expect(rows[1].querySelector(".sbrun-time")?.textContent).toContain("2.0s");
  });

  it("shows internal scope tabs and filters by session", async () => {
    sidebarProcessesState();
    await flush();
    renderProcesses();

    const tabs = win.document.querySelectorAll("#processesBody .proc-scope");
    expect(tabs.length).toBe(3); // «Все» + две сессии
    expect(tabs[0].getAttribute("aria-pressed")).toBe("true");

    selectScope("ses_other");
    let rows = win.document.querySelectorAll("#processesBody .sbrun");
    expect(rows.length).toBe(1);
    expect(rows[0].querySelector(".sbrun-task")?.textContent).toBe("old command");

    selectScope("*");
    rows = win.document.querySelectorAll("#processesBody .sbrun");
    expect(rows.length).toBe(2);
  });

  it("marks running rows and the live scope tab", async () => {
    sidebarProcessesState();
    await flush();
    renderProcesses();

    expect(win.document.querySelectorAll("#processesBody .sbrun.live").length).toBe(1);
    expect(
      win.document.querySelector('.proc-scope[data-scope="ses_proc_list"] .proc-scope-live'),
    ).toBeTruthy();
    expect(win.document.querySelector('.proc-scope[data-scope="ses_other"] .proc-scope-live')).toBeNull();
  });

  it("opens another session's row with that session, not the current chat", async () => {
    sidebarProcessesState();
    await flush();
    renderProcesses();
    selectScope("ses_other");

    const row = win.document.querySelector("#processesBody .sbrun") as HTMLElement;
    row.click();
    await flush();

    expect(processUrls.some((u) => u.includes("id=proc_old") && u.includes("session=ses_other"))).toBe(true);
    expect(processUrls.some((u) => u.includes("session=ses_proc_list"))).toBe(false);
  });
});
