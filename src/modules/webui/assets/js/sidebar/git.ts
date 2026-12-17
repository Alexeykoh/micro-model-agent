// Changes tab for `mma web`: git working tree + stage/unstage/commit/discard.
//
// Список — `GET /api/git/changes`, diff файла — `GET /api/git/diff` в стек
// панели (список → diff → назад). Пишущие действия идут через approval
// (`./git-actions.ts`, спека `2026-12-01-web-git-actions-design`): discard и
// commit подтверждаются штатным `openConfirm`, stage/unstage обратимы.
// Весь вывод (пути, diff, ошибки) — только `textContent`, никакого innerHTML.
import { api } from "../api.js";
import { el, icon } from "../dom.js";
import { openConfirm } from "../dialog.js";
import { t } from "../i18n.js";
import { performGitAction, gitActionBusy, type GitActionName } from "./git-actions.js";
import { mqNarrow } from "./state.js";
import { sidebarDrawerOpen, setSidebarDrawer } from "./drawer.js";
import { buildGitDiffNode, type DiffMode } from "./git-diff-view.js";
import { openFilePreview } from "../file-view.js";
import { hooks } from "../store.js";
import type { Dict } from "../core/store/types.js";

interface GitRow {
  path: string;
  index: string;
  worktree: string;
  oldPath?: string;
}

let rows: GitRow[] = [];
let branch = "";
let loaded = false;
let failed = false;
/** Открытый diff (стек внутри панели): null — список. */
let diffView: { path: string; staged: boolean; text: string | null; note: string } | null = null;
let diffMode: DiffMode = "split";
let loadingDiff = false;
/** Черновик commit-message переживает перерисовку списка. */
let commitDraft = "";
/** Последняя ошибка действия (пусто — нет). */
let errorText = "";

function bodyEl(): HTMLElement | null {
  return document.getElementById("gitBody");
}

const STAGED = (r: GitRow): boolean => r.index !== " " && r.index !== "?";
const bothOf = (r: GitRow): boolean => r.index !== " " && r.index !== "?" && r.worktree !== " ";

/** Discard доступен только отслеживаемой правке/удалению в рабочем дереве. */
function discardable(r: GitRow): boolean {
  const tracked = r.index === " " || r.index === "M" || r.index === "D";
  return tracked && (r.worktree === "M" || r.worktree === "D");
}

function actionButton(label: string, action: GitActionName, paths: string[]): HTMLButtonElement {
  const btn = el("button", "git-act git-act-" + action, label);
  btn.type = "button";
  btn.disabled = gitActionBusy();
  btn.addEventListener("click", () => void execAction(action, paths));
  return btn;
}

function rowIconBtn(cls: string, iconName: string, labelKey: string, act: () => void): HTMLButtonElement {
  const btn = el("button", "git-act git-row-icon " + cls);
  btn.type = "button";
  const label = t(labelKey);
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.appendChild(icon(iconName));
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    act();
  });
  return btn;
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

/** Одна строка: открыть diff + действия по статусу файла. */
function rowNode(r: GitRow, staged: boolean): HTMLElement {
  const glyph = staged ? r.index : r.worktree === " " ? r.index : r.worktree;
  const row = el("div", "git-row");
  const open = el("button", "git-open");
  open.type = "button";
  const mark = el("span", "git-st st-" + (glyph === "?" ? "q" : glyph.toLowerCase()), glyph);
  open.appendChild(mark);
  const label = el("span", "git-path", r.oldPath ? `${r.oldPath} → ${r.path}` : r.path);
  label.title = r.path;
  open.appendChild(label);
  open.addEventListener("click", () => void openDiff(r.path, staged));
  row.appendChild(open);
  const acts = el("span", "git-row-acts");
  acts.appendChild(rowIconBtn("git-row-preview", "eye", "web.git.preview", () => openFilePreview(r.path)));
  acts.appendChild(rowIconBtn("git-row-attach", "paperclip", "web.git.attach", () => attachPath(r.path)));
  if (staged) {
    acts.appendChild(actionButton(t("web.git.unstage"), "unstage", [r.path]));
  } else {
    acts.appendChild(actionButton(t("web.git.stage"), "stage", [r.path]));
    if (discardable(r)) {
      const btn = el("button", "git-act git-act-discard", t("web.git.discard"));
      btn.type = "button";
      btn.disabled = gitActionBusy();
      btn.addEventListener("click", () => confirmDiscard(r.path));
      acts.appendChild(btn);
    }
  }
  row.appendChild(acts);
  return row;
}

function section(titleKey: string, list: GitRow[], staged: boolean): HTMLElement | null {
  if (list.length === 0) return null;
  const sec = el("div", "sec git-sec");
  const body = el("div", "sec-body");
  for (const r of list) body.appendChild(rowNode(r, staged));
  sec.appendChild(body);
  const h = el("button", "sec-h");
  h.type = "button";
  h.appendChild(el("span", "arrow", "▾"));
  h.appendChild(document.createTextNode(" " + t(titleKey)));
  h.appendChild(el("span", "n", String(list.length)));
  sec.insertBefore(h, body);
  return sec;
}

/** Строка commit-message + кнопка; есть только при непустой staged-секции. */
function commitNode(stagedCount: number): HTMLElement {
  const box = el("div", "git-commit");
  const input = el("input", "git-commit-msg");
  input.type = "text";
  input.maxLength = 2000;
  input.placeholder = t("web.git.commit_placeholder");
  input.value = commitDraft;
  input.addEventListener("input", () => {
    commitDraft = input.value;
  });
  box.appendChild(input);
  const btn = el("button", "git-act git-commit-btn", t("web.git.commit"));
  btn.type = "button";
  btn.disabled = gitActionBusy();
  btn.addEventListener("click", () => requestCommit(stagedCount));
  box.appendChild(btn);
  return box;
}

function listNode(): HTMLElement {
  const wrap = el("div", "git-list");
  if (failed) wrap.appendChild(el("div", "fdim", t("web.git.error")));
  else if (!loaded) wrap.appendChild(el("div", "fdim", t("web.git.loading")));
  else if (rows.length === 0) wrap.appendChild(el("div", "fdim", t("web.git.empty")));
  else {
    const head = el("div", "git-head");
    head.appendChild(el("span", "git-branch", "⎇ " + (branch || t("web.git.detached"))));
    head.appendChild(el("span", "git-count", t("web.git.count", { count: String(rows.length) })));
    wrap.appendChild(head);
    const unstaged = rows.filter((r) => !STAGED(r) || r.index === "?");
    const staged = rows.filter((r) => STAGED(r) || bothOf(r));
    const s1 = section("web.git.unstaged", unstaged, false);
    const s2 = section("web.git.staged", staged, true);
    if (s1) wrap.appendChild(s1);
    if (s2) wrap.appendChild(s2);
    if (staged.length > 0) wrap.appendChild(commitNode(staged.length));
  }
  if (gitActionBusy()) wrap.appendChild(el("div", "git-busy", t("web.git.busy")));
  if (errorText) wrap.appendChild(el("div", "git-err", errorText));
  return wrap;
}

function diffNode(): HTMLElement {
  const v = diffView;
  return buildGitDiffNode({
    path: v ? v.path : "",
    text: v ? v.text : null,
    note: v ? v.note : "",
    mode: diffMode,
    onBack: () => {
      diffView = null;
      renderGit();
    },
    onPreview: (path) => openFilePreview(path),
    onAttach: (path) => attachPath(path),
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
  host.appendChild(diffView ? diffNode() : listNode());
}

async function openDiff(path: string, staged: boolean): Promise<void> {
  if (loadingDiff) return;
  loadingDiff = true;
  diffView = { path, staged, text: null, note: "" };
  renderGit();
  const q = "/api/git/diff?path=" + encodeURIComponent(path) + (staged ? "&staged=1" : "");
  const r = await api<Dict>(q);
  if (!r.ok || !r.data) {
    diffView = { path, staged, text: "", note: t("web.git.error") };
  } else if (r.data.untracked === true) {
    // Untracked-файл не в diff — показываем метку, а не его содержимое.
    diffView = { path, staged, text: "", note: t("web.git.untracked") };
  } else {
    let text = typeof r.data.diff === "string" ? r.data.diff : "";
    if (r.data.truncated === true) text += "\n\n" + t("web.git.truncated");
    diffView = { path, staged, text, note: "" };
  }
  loadingDiff = false;
  renderGit();
}

/** approve → action; на успех перечитывает список, на отказ — строка ошибки. */
async function execAction(action: GitActionName, paths: string[], message?: string): Promise<void> {
  errorText = "";
  const run = performGitAction({ action, paths, ...(message !== undefined ? { message } : {}) });
  renderGit(); // busy-строка и disabled-кнопки до ответа
  const res = await run;
  if (res.ok) {
    if (action === "commit") commitDraft = "";
  } else {
    errorText = res.detail;
  }
  await load();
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
  } else {
    failed = false;
    rows = Array.isArray(r.data.files) ? (r.data.files as GitRow[]) : [];
    branch = typeof r.data.branch === "string" ? r.data.branch : "";
    if (r.data.repo === false) rows = [];
  }
  loaded = true;
  renderGit();
}

/** Вкладка открылась: показать сразу кеш, затем перечитать (как у MCP). */
export function sidebarGitState(): void {
  if (!bodyEl()) return;
  renderGit();
  void load();
}

/** Рост `filesRevision` или SSE `git`: активная вкладка перечитывает список. */
export function sidebarGitChanged(): void {
  const pane = document.getElementById("pane-git");
  if (pane && !pane.hidden && !diffView) void load();
}

/** Открыть вкладку Changes (клик по чипу `● N`): дровер на узком экране. */
export function openGitChangesTab(): void {
  const tabs = document.querySelector(".sb");
  if (!tabs) return;
  const tab = tabs.querySelector<HTMLElement>('.sb-tab[data-tab="git"]');
  if (tab) tab.click();
  if (mqNarrow() && !sidebarDrawerOpen()) setSidebarDrawer(true);
}
