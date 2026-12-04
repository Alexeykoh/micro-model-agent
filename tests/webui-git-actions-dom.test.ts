// DOM coverage for the Changes tab writing flow: stage renders, approve→action
// is the only path to the server, empty commit messages never leave the client,
// and discard asks for confirmation first.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const HTML = `
  <div class="sb">
    <div class="sb-tabs">
      <button class="sb-tab" type="button" data-tab="git" aria-controls="pane-git"></button>
    </div>
    <div class="sb-pane" id="pane-git"><div id="gitBody"></div></div>
  </div>
  <div id="confirmOverlay">
    <div id="confirmTitle"></div>
    <div id="confirmMsg"></div>
    <button id="confirmAccept" type="button"></button>
    <button id="confirmCancel" type="button"></button>
  </div>
  <div id="saveIndicator"></div>`;

const win = setupHappyDom(HTML);
const g = globalThis as unknown as Record<string, unknown>;

const DICT: Record<string, string> = {
  "web.git.stage": "stage",
  "web.git.unstage": "unstage",
  "web.git.discard": "discard",
  "web.git.commit": "commit",
  "web.git.cancel": "cancel",
  "web.git.commit_placeholder": "commit message",
  "web.git.commit_title": "Commit staged changes?",
  "web.git.commit_body": "{count} file(s): {message}",
  "web.git.discard_title": "Discard local changes?",
  "web.git.discard_body": "{path} will be lost",
  "web.git.busy": "applying…",
  "web.git.message_required": "a commit message is required",
  "web.git.error": "git unavailable",
  "web.git.loading": "reading git:",
  "web.git.empty": "clean",
  "web.git.count": "{count} changed",
  "web.git.detached": "detached",
  "web.git.unstaged": "changes",
  "web.git.staged": "staged",
};

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.dicts = { en: DICT };
const gitUi = await import("../src/modules/webui/assets/js/sidebar/git.js");

interface Recorded {
  url: string;
  body: Record<string, unknown> | null;
}

const calls: Recorded[] = [];
let staged = false;

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

g.fetch = async (url: string, init?: { body?: unknown }): Promise<Response> => {
  const href = String(url);
  const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  calls.push({ url: href, body });
  if (href.startsWith("/api/git/changes")) {
    return reply({
      repo: true,
      branch: "main",
      files: [
        { path: "a.txt", index: staged ? "M" : " ", worktree: staged ? " " : "M" },
        { path: "new.txt", index: "?", worktree: "?" },
      ],
    });
  }
  if (href === "/api/git/approve") return reply({ ok: true, approvalId: "ga-1" });
  if (href === "/api/git/action") {
    const action = body?.action;
    if (action === "stage") staged = true;
    if (action === "unstage" || action === "commit") staged = false;
    return reply({ ok: true, action, paths: body?.paths ?? [] });
  }
  return reply({ error: "not_found" }, 404);
};

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

function q<T extends Element>(sel: string): T | null {
  return win.document.querySelector<T>(sel);
}

function posted(action: string): Recorded[] {
  return calls.filter((c) => c.url === "/api/git/action" && c.body?.action === action);
}

describe("Changes tab git actions (DOM)", () => {
  it("stages via approve→action, validates commit message and confirms discard", async () => {
    gitUi.sidebarGitState();
    await flush();

    // List shows per-row actions: stage for both, discard only for tracked.
    expect(q(".git-branch")?.textContent).toContain("main");
    expect(q(".git-act-stage")).not.toBeNull();
    expect(q(".git-act-unstage")).toBeNull();
    const discardButtons = win.document.querySelectorAll(".git-act-discard");
    expect(discardButtons.length).toBe(1);
    expect(q(".git-commit-msg")).toBeNull();

    // Stage: approve first, then the same request + approvalId.
    q<HTMLElement>(".git-act-stage")?.click();
    await flush();
    const approves = calls.filter((c) => c.url === "/api/git/approve");
    expect(approves.length).toBe(1);
    expect(approves[0].body).toMatchObject({ action: "stage", paths: ["a.txt"] });
    const stageActions = posted("stage");
    expect(stageActions.length).toBe(1);
    expect(stageActions[0].body).toMatchObject({ paths: ["a.txt"], approvalId: "ga-1" });

    // Reloaded list: file is staged, commit box appears.
    expect(q(".git-act-unstage")).not.toBeNull();
    const input = q<HTMLInputElement>(".git-commit-msg");
    expect(input).not.toBeNull();

    // Empty message never reaches the server.
    const before = calls.length;
    if (input) {
      input.value = "   ";
      input.dispatchEvent(new win.Event("input"));
    }
    q<HTMLElement>(".git-commit-btn")?.click();
    await flush();
    expect(calls.length).toBe(before);
    expect(q(".git-err")?.textContent).toBe("a commit message is required");

    // A real message opens the confirm dialog; only accepting posts the action.
    if (input) {
      input.value = "fix: changes tab";
      input.dispatchEvent(new win.Event("input"));
    }
    q<HTMLElement>(".git-commit-btn")?.click();
    await flush();
    expect(q("#confirmOverlay")?.classList.contains("open")).toBe(true);
    expect(posted("commit").length).toBe(0);
    q<HTMLElement>("#confirmAccept")?.click();
    await flush();
    const commits = posted("commit");
    expect(commits.length).toBe(1);
    expect(commits[0].body).toMatchObject({ message: "fix: changes tab", approvalId: "ga-1" });

    // Discard also asks first.
    q<HTMLElement>(".git-act-discard")?.click();
    await flush();
    expect(q("#confirmOverlay")?.classList.contains("open")).toBe(true);
    expect(posted("discard").length).toBe(0);
    q<HTMLElement>("#confirmAccept")?.click();
    await flush();
    expect(posted("discard").length).toBe(1);
    expect(posted("discard")[0].body).toMatchObject({ paths: ["a.txt"] });
  });
});
