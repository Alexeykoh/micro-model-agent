// Changes tab UX: always-visible row actions, collapsible sections, bulk
// stage/unstage, canonical unified default diff with stats, and compact stage
// toggle inside the diff view.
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
  "web.git.stage": "Stage file",
  "web.git.unstage": "Unstage file",
  "web.git.discard": "Discard changes",
  "web.git.stage_all": "Stage all ({count})",
  "web.git.unstage_all": "Unstage all ({count})",
  "web.git.commit": "Commit",
  "web.git.commit_placeholder": "commit message",
  "web.git.commit_hint": "Ctrl+Enter",
  "web.git.staged_count": "{count} in index",
  "web.git.refresh": "Refresh",
  "web.git.busy": "busy",
  "web.git.error": "git unavailable",
  "web.git.loading": "reading git…",
  "web.git.empty": "clean",
  "web.git.count": "{count} changed",
  "web.git.detached": "detached",
  "web.git.unstaged": "Unstaged",
  "web.git.staged": "Staged",
  "web.git.back": "back",
  "web.git.preview": "Preview",
  "web.git.attach": "Attach",
  "web.git.mode_split": "Side-by-side diff",
  "web.git.mode_unified": "Inline unified diff",
  "web.git.mode_split_short": "Split",
  "web.git.mode_unified_short": "Unified",
  "web.git.col_old": "A · before",
  "web.git.col_new": "B · after",
  "web.git.no_diff": "no changes in this view",
  "web.git.untracked": "untracked file",
  "web.git.truncated": "truncated",
  "web.git.st_m": "Modified",
  "web.git.st_a": "Added",
  "web.git.st_d": "Deleted",
  "web.git.st_r": "Renamed",
  "web.git.st_u": "Untracked",
  "web.git.st_c": "Conflict",
  "web.git.err_no_repo": "not a git repository",
};

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.dicts = { en: DICT };
const gitUi = await import("../src/modules/webui/assets/js/sidebar/git.js");

interface Recorded {
  url: string;
  body: Record<string, unknown> | null;
}
const calls: Recorded[] = [];
let stagedFile = false;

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
        { path: "docs/notes.md", index: " ", worktree: "M" },
        { path: "new.txt", index: "?", worktree: "?" },
        { path: "staged.ts", index: stagedFile ? "M" : " ", worktree: stagedFile ? " " : "M" },
        { path: "ready.ts", index: "A", worktree: " " },
      ],
    });
  }
  if (href.startsWith("/api/git/diff")) {
    return reply({
      diff: "@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n",
      truncated: false,
      bytes: 30,
    });
  }
  if (href === "/api/git/approve") return reply({ ok: true, approvalId: "ga-ux" });
  if (href === "/api/git/action") {
    if (body?.action === "stage" && Array.isArray(body.paths) && body.paths.includes("staged.ts")) stagedFile = true;
    if (body?.action === "unstage") stagedFile = false;
    return reply({ ok: true, action: body?.action, paths: body?.paths ?? [] });
  }
  return reply({ error: "not_found" }, 404);
};

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
}
function q<T extends Element>(sel: string): T | null {
  return win.document.querySelector<T>(sel);
}
function posted(action: string): Recorded[] {
  return calls.filter((c) => c.url === "/api/git/action" && c.body?.action === action);
}

describe("Changes tab UX (DOM)", () => {
  it("renders canonical header, status badges and always-visible row actions", async () => {
    gitUi.sidebarGitState();
    await flush();
    expect(q(".git-branch")?.textContent).toBe("main");
    expect(q(".git-count")?.textContent).toBe("4 changed");
    expect(q(".git-refresh")?.getAttribute("title")).toBe("Refresh");
    // Untracked uses the U badge instead of a raw question mark.
    const untracked = win.document.querySelector(".git-row .st-u");
    expect(untracked?.textContent).toBe("U");
    expect(untracked?.getAttribute("title")).toBe("Untracked");
    // Directory and basename are split for readability.
    expect(q(".git-row .git-path-dir")?.textContent).toBe("docs/");
    expect(q(".git-row .git-path-name")?.textContent).toBe("notes.md");
    // Row actions are real icon buttons with accessible labels.
    expect(q(".git-row .git-act-stage")?.getAttribute("aria-label")).toBe("Stage file");
    expect(q(".git-row .git-row-preview")?.getAttribute("aria-label")).toBe("Preview");
    expect(win.document.querySelectorAll(".git-row .git-act-discard").length).toBe(2);
    // Commit panel is textarea + primary button + shortcut hint.
    expect(q(".git-commit-msg")?.tagName).toBe("TEXTAREA");
    expect(q(".git-commit-hint")?.textContent).toBe("Ctrl+Enter");
    expect(q(".git-commit-btn")?.textContent).toBe("Commit");
  });

  it("collapses sections and runs bulk stage/unstage over all paths", async () => {
    const head = q<HTMLElement>(".git-sec-unstaged .git-sec-head");
    expect(head?.getAttribute("aria-expanded")).toBe("true");
    head?.click();
    expect(q(".git-sec-unstaged .git-sec-body")?.classList.contains("collapsed")).toBe(true);
    expect(q(".git-sec-unstaged .git-sec-head")?.getAttribute("aria-expanded")).toBe("false");
    q<HTMLElement>(".git-sec-unstaged .git-sec-head")?.click();
    expect(q(".git-sec-unstaged .git-sec-body")?.classList.contains("collapsed")).toBe(false);

    q<HTMLElement>(".git-stage-all")?.click();
    await flush();
    expect(posted("stage")[0]?.body).toMatchObject({ paths: ["docs/notes.md", "new.txt", "staged.ts"] });
    q<HTMLElement>(".git-unstage-all")?.click();
    await flush();
    expect(posted("unstage")[0]?.body).toMatchObject({ paths: ["staged.ts", "ready.ts"] });
  });

  it("opens a unified diff by default with stats and a stage toggle", async () => {
    q<HTMLElement>(".git-row .git-open")?.click();
    await flush();
    expect(q(".git-diff-view")).not.toBeNull();
    expect(q(".git-unified")).not.toBeNull();
    expect(q(".git-split")).toBeNull();
    expect(q(".git-stat-add")?.textContent).toBe("+1");
    expect(q(".git-stat-del")?.textContent).toBe("-1");
    expect(q(".git-diff-status")?.textContent).toBe("Modified");
    expect(q(".git-diff-stage")?.getAttribute("title")).toBe("Stage file");
    // Stage toggle stays in the diff view and switches to unstaged?
    q<HTMLElement>(".git-mode-btn")?.click();
    expect(q(".git-split")).not.toBeNull();
    q<HTMLElement>(".git-mode-btn:last-child")?.click();
    expect(q(".git-unified")).not.toBeNull();
    q<HTMLElement>(".git-back")?.click();
    await flush();
    expect(q(".git-list")).not.toBeNull();
  });
});
