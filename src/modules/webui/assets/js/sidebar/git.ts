// Changes tab for `mma web`: git working tree, diff viewer and approve-gated
// stage/unstage/commit/discard actions. List markup lives in `./git-list.ts`,
// diff rendering in `./git-diff-view.ts`; all text goes through textContent.
import { api } from "../api.js";
import { openConfirm } from "../dialog.js";
import { t } from "../i18n.js";
import { performGitAction, gitActionBusy, type GitActionName } from "./git-actions.js";
import { mqNarrow } from "./state.js";
import { sidebarDrawerOpen, setSidebarDrawer } from "./drawer.js";
import { buildGitDiffNode, type DiffMode } from "./git-diff-view.js";
import { buildGitListNode, type GitListOpts, type GitSectionKey } from "./git-list.js";
import { isStagedRow, sectionsOf, statusGlyph, type GitRow } from "./git-format.js";
import { openFilePreview } from "../file-view.js";
import { hooks } from "../store.js";
import type { Dict } from "../core/store/types.js";

interface DiffView {
  path: string;
  staged: boolean;
  text: string | null;
  note: string;
}

let rows: GitRow[] = [];
let branch = "";
let repo = true;
let loaded = false;
let failed = false;
let diffView: DiffView | null = null;
let diffMode: DiffMode = "unified";
let diffSeq = 0;
let commitDraft = "";
let errorText = "";
const collapsed: Record<GitSectionKey, boolean> = { unstaged: false, staged: false };

function bodyEl(): HTMLElement | null {
  return document.getElementById("gitBody");
}

function attachPath(path: string): void {
  hooks.attachPath?.(path);
}

function confirmDiscard(path: string): void {
  openConfirm({
    title: t("web.git.discard_title"),
    body: t("web.git.discard_body", { path }),
    acceptLabel: t("web.git.discard"),
    cancelLabel: t("web.git.cancel"),
    onAccept: () => void execAction("discard", [path]),
  });
}

function listOpts(): GitListOpts {
  return {
    rows,
    branch,
    repo,
    loaded,
    failed,
    busy: gitActionBusy(),
    errorText,
    commitDraft,
    collapsed,
    onRefresh: () => void load(),
    onOpenDiff: (path, staged) => void openDiff(path, staged),
    onPreview: (path) => openFilePreview(path),
    onAttach: attachPath,
    onStage: (path) => void execAction("stage", [path]),
    onUnstage: (path) => void execAction("unstage", [path]),
    onDiscard: confirmDiscard,
    onStageAll: (paths) => void execAction("stage", paths),
    onUnstageAll: (paths) => void execAction("unstage", paths),
    onToggleSection: (key) => {
      collapsed[key] = !collapsed[key];
      renderGit();
    },
    onCommitInput: (value) => {
      commitDraft = value;
    },
    onCommit: () => requestCommit(sectionsOf(rows).staged.length),
  };
}

function diffNode(v: DiffView): HTMLElement {
  const row = rows.find((r) => r.path === v.path) || null;
  const staged = v.staged;
  const glyph = row ? statusGlyph(row, staged) : "";
  let stageAction: GitActionName | null = null;
  if (row) stageAction = staged ? (isStagedRow(row) ? "unstage" : null) : "stage";
  return buildGitDiffNode({
    path: v.path,
    text: v.text,
    note: v.note,
    mode: diffMode,
    status: glyph,
    stageAction,
    busy: gitActionBusy(),
    onStageToggle: row ? () => void execAction(stageAction || "stage", [v.path]) : undefined,
    onBack: () => {
      diffView = null;
      renderGit();
    },
    onPreview: (path) => openFilePreview(path),
    onAttach: attachPath,
    onMode: (mode) => {
      diffMode = mode;
      renderGit();
    },
  });
}

export function renderGit(): void {
  const host = bodyEl();
  if (!host) return;
  host.textContent = "";
  host.appendChild(diffView ? diffNode(diffView) : buildGitListNode(listOpts()));
}

async function fetchDiffInto(seq: number, path: string, staged: boolean): Promise<void> {
  const q = "/api/git/diff?path=" + encodeURIComponent(path) + (staged ? "&staged=1" : "");
  const r = await api<Dict>(q);
  if (seq !== diffSeq) return;
  if (!r.ok || !r.data) {
    diffView = { path, staged, text: "", note: t("web.git.error") };
  } else if (r.data.untracked === true) {
    diffView = { path, staged, text: "", note: t("web.git.untracked") };
  } else {
    let text = typeof r.data.diff === "string" ? r.data.diff : "";
    if (r.data.truncated === true) text += "\n\n" + t("web.git.truncated");
    const note = text.trim() ? "" : t("web.git.no_diff");
    diffView = { path, staged, text, note };
  }
  renderGit();
}

async function openDiff(path: string, staged: boolean): Promise<void> {
  const seq = ++diffSeq;
  diffView = { path, staged, text: null, note: "" };
  renderGit();
  await fetchDiffInto(seq, path, staged);
}

/** approve -> action; busy disables controls, failures land in `errorText`. */
async function execAction(action: GitActionName, paths: string[], message?: string): Promise<void> {
  errorText = "";
  const run = performGitAction({ action, paths, ...(message !== undefined ? { message } : {}) });
  renderGit();
  const res = await run;
  if (res.ok) {
    if (action === "commit") commitDraft = "";
    if (diffView && paths.includes(diffView.path)) {
      if (action === "discard") diffView = null;
      else if (action === "stage") diffView = { ...diffView, staged: true, text: null, note: "" };
      else if (action === "unstage") diffView = { ...diffView, staged: false, text: null, note: "" };
    }
  } else {
    errorText = res.detail;
  }
  await load();
  if (diffView && diffView.text === null) {
    const seq = ++diffSeq;
    await fetchDiffInto(seq, diffView.path, diffView.staged);
  }
}

function requestCommit(stagedCount: number): void {
  const message = commitDraft.trim();
  if (!message) {
    errorText = t("web.git.message_required");
    renderGit();
    return;
  }
  openConfirm({
    title: t("web.git.commit_title"),
    body: t("web.git.commit_body", { count: String(stagedCount), message }),
    acceptLabel: t("web.git.commit"),
    cancelLabel: t("web.git.cancel"),
    onAccept: () => void execAction("commit", [], message),
  });
}

async function load(): Promise<void> {
  const r = await api<Dict>("/api/git/changes");
  if (!r.ok || !r.data) {
    failed = true;
    rows = [];
    repo = true;
  } else {
    failed = false;
    repo = r.data.repo !== false;
    rows = repo && Array.isArray(r.data.files) ? (r.data.files as GitRow[]) : [];
    branch = typeof r.data.branch === "string" ? r.data.branch : "";
  }
  loaded = true;
  renderGit();
}

export function sidebarGitState(): void {
  if (!bodyEl()) return;
  renderGit();
  void load();
}

/** SSE `git`/filesRevision: refresh the list while it is visible. */
export function sidebarGitChanged(): void {
  const pane = document.getElementById("pane-git");
  if (pane && !pane.hidden && !diffView) void load();
}

/** Open Changes from the footer chip; expand the drawer on narrow screens. */
export function openGitChangesTab(): void {
  const tabs = document.querySelector(".sb");
  if (!tabs) return;
  const tab = tabs.querySelector<HTMLElement>('.sb-tab[data-tab="git"]');
  if (tab) tab.click();
  if (mqNarrow() && !sidebarDrawerOpen()) setSidebarDrawer(true);
}
