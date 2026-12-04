// DOM coverage for the process output popup and the chat process card.
// The popup polls `/api/process` while open, paints the buffered tail and can
// stop the process; the chat card turns a `proc_…` id from bash output into a
// button that opens the same popup.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const HTML = `
  <div id="msgs" class="msgs" role="log"></div>
  <div class="overlay overlay-nested" id="subOverlay">
    <div class="modal modal-sub" role="dialog" aria-modal="true" aria-labelledby="subTitle">
      <div class="modal-top"><span id="subTitle"></span><button class="x linkbtn" id="closeSub" type="button">✕ close</button></div>
      <div class="modal-body provider-body" id="subHost"></div>
    </div>
  </div>`;

const win = setupHappyDom(HTML);
const g = globalThis as unknown as Record<string, unknown>;

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.dialog.close": "close",
    "web.process.title": "Process output",
    "web.process.status_running": "running",
    "web.process.status_exited": "exited",
    "web.process.status_killed": "stopped",
    "web.process.exit_code": "exit code {code}",
    "web.process.started_at": "started {time}",
    "web.process.duration": "took {duration}",
    "web.process.refresh": "refresh",
    "web.process.kill": "stop",
    "web.process.killing": "stopping…",
    "web.process.output": "output",
    "web.process.empty": "No output yet.",
    "web.process.loading": "Loading output…",
    "web.process.unavailable": "Process output is not available.",
    "web.process.gone": "gone",
    "web.process.open_title": "open output",
    "web.process.card": "background process",
    "web.process.card_open": "view output",
  },
};

const { openProcessView, closeProcessView } = await import(
  "../src/modules/webui/assets/js/process-view.js"
);
const { appendProcessCards, processIdsIn } = await import(
  "../src/modules/webui/assets/js/feed/process-card.js"
);

const SESSION = "ses_dom_proc";
const PROC = "proc_m5x_1";
let killed = false;
const calls: string[] = [];
const originalFetch = g.fetch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeAll(() => {
  g.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://localhost/");
    calls.push((init?.method || "GET") + " " + url.pathname + url.search);
    if (url.pathname === "/api/process/kill") {
      killed = true;
      return json({
        ok: true,
        process: {
          id: PROC,
          pid: 42,
          command: "npm run dev",
          cwd: "/w",
          status: "killed",
          exitCode: null,
          startedAt: "2026-12-03T10:00:00.000Z",
          endedAt: "2026-12-03T10:00:01.000Z",
          durationMs: 1000,
          running: false,
        },
      });
    }
    if (url.pathname === "/api/process") {
      return json({
        process: {
          id: PROC,
          pid: 42,
          command: "npm run dev",
          cwd: "/w",
          status: killed ? "killed" : "running",
          exitCode: killed ? null : null,
          startedAt: "2026-12-03T10:00:00.000Z",
          endedAt: killed ? "2026-12-03T10:00:01.000Z" : null,
          durationMs: killed ? 1000 : 500,
          running: !killed,
          log: "line one\nline two",
          tail: 300,
        },
      });
    }
    return json({}, 404);
  };
});

afterAll(() => {
  g.fetch = originalFetch;
});

afterEach(() => {
  closeProcessView();
  killed = false;
  calls.length = 0;
  const host = win.document.getElementById("subHost");
  if (host) host.textContent = "";
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("webui process popup", () => {
  it("opens on the shared subdialog and paints the live tail", async () => {
    openProcessView(PROC, SESSION);
    await flush();
    const overlay = win.document.getElementById("subOverlay") as HTMLElement;
    const title = win.document.getElementById("subTitle") as HTMLElement;
    expect(overlay.classList.contains("open")).toBe(true);
    expect(title.textContent).toContain(PROC);
    const status = win.document.querySelector(".process-view .proc-status") as HTMLElement;
    expect(status.textContent).toBe("running");
    const meta = win.document.querySelector(".process-view .proc-meta") as HTMLElement;
    expect(meta.textContent).toContain("started");
    expect(meta.textContent).toContain("500ms");
    const out = win.document.querySelector(".process-view .proc-out") as HTMLElement;
    expect(out.textContent).toContain("line one");
    expect(calls.some((c) => c.startsWith("GET /api/process?") && c.includes(SESSION))).toBe(true);
  });

  it("stops the process from the popup and hides the kill button", async () => {
    openProcessView(PROC, SESSION);
    await flush();
    const killBtn = win.document.querySelector(".process-view .proc-kill") as HTMLButtonElement;
    expect(killBtn.hidden).toBe(false);
    killBtn.click();
    await flush();
    expect(calls.some((c) => c.startsWith("POST /api/process/kill"))).toBe(true);
    const status = win.document.querySelector(".process-view .proc-status") as HTMLElement;
    expect(status.textContent).toBe("stopped");
    expect(killBtn.hidden).toBe(true);
  });
});

describe("chat process card", () => {
  it("finds unique process ids in output", () => {
    const ids = processIdsIn("started proc_m5x_1 and proc_m5x_1 again; proc_abc_2 done");
    expect(ids).toEqual(["proc_m5x_1", "proc_abc_2"]);
    expect(processIdsIn("no process here")).toEqual([]);
  });

  it("renders a clickable row that opens the popup", async () => {
    const feed = win.document.createElement("div");
    appendProcessCards(feed, SESSION, "started proc_m5x_1", "npm run dev");
    const row = feed.querySelector(".procrow") as HTMLButtonElement;
    expect(row).not.toBeNull();
    expect(row.textContent).toContain("npm run dev");
    row.click();
    await flush();
    const overlay = win.document.getElementById("subOverlay") as HTMLElement;
    expect(overlay.classList.contains("open")).toBe(true);
  });
});
