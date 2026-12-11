// Аудит 2026-12-11 (MQ2WO9): ответ прошлой сессии Subagents не должен
// перезаписывать список текущей (sid-guard + seq в `sidebar/subagents.ts`).
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="sb" data-sid="A"></div>
  <div class="sidebar-body"><div id="subagentsBody"></div></div>
`);

const g = globalThis as unknown as Record<string, unknown>;

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.subagents.loading": "loading",
    "web.subagents.empty": "empty",
    "web.subagents.unavailable": "unavailable",
    "web.subagents.untitled": "untitled",
    "web.subagents.summary": "{total} runs · {running} live",
    "web.subagents.iters": "{n} it",
  },
};

const sidebarState = await import("../src/modules/webui/assets/js/sidebar/state.js");
const subagents = await import("../src/modules/webui/assets/js/sidebar/subagents.js");

type Reply = (res: Response) => void;
let replies: Record<string, Reply>;

beforeEach(() => {
  replies = {};
  sidebarState.sb.el = win.document.getElementById("sb") as HTMLElement;
  sidebarState.sb.el.dataset.sid = "A";
  sidebarState.sb.active = "subagents";
  win.document.getElementById("subagentsBody")?.replaceChildren();
  g.fetch = (url: string): Promise<Response> =>
    new Promise<Response>((resolve) => {
      const sid = decodeURIComponent(String(url).split("/sessions/")[1].split("/")[0]);
      replies[sid] = resolve;
    });
});

function runs(sid: string): Response {
  return new Response(
    JSON.stringify({ runs: [{ runId: `r-${sid}`, task: `task-${sid}`, status: "done" }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("subagents: stale-ответ прошлой сессии", () => {
  it("не перезаписывает runs после смены сессии", async () => {
    subagents.sidebarSubagentsState(); // запрос A
    await flush();
    expect(Object.keys(replies)).toContain("A");

    sidebarState.sb.el.dataset.sid = "B";
    subagents.sidebarSubagentsState(); // запрос B
    await flush();
    expect(Object.keys(replies)).toContain("B");

    // B отвечает первым — его список должен остаться.
    replies.B(runs("B"));
    await flush();
    expect(win.document.getElementById("subagentsBody")?.textContent).toContain("task-B");

    // Запоздавший A не имеет права перезаписать B.
    replies.A(runs("A"));
    await flush();
    const body = win.document.getElementById("subagentsBody")?.textContent || "";
    expect(body).toContain("task-B");
    expect(body).not.toContain("task-A");
  });
});
