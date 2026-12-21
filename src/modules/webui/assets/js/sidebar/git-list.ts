// Changes tab list: branch header, collapsible staged/unstaged sections,
// file rows with always-visible actions and the commit panel. DOM only.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import {
  iconAction,
  isDiscardable,
  pathNode,
  sectionsOf,
  statusBadge,
  statusGlyph,
  type GitRow,
} from "./git-format.js";

export type GitSectionKey = "unstaged" | "staged";

export interface GitListOpts {
  rows: GitRow[];
  branch: string;
  repo: boolean;
  loaded: boolean;
  failed: boolean;
  busy: boolean;
  errorText: string;
  commitDraft: string;
  collapsed: Record<GitSectionKey, boolean>;
  onRefresh: () => void;
  onOpenDiff: (path: string, staged: boolean) => void;
  onPreview: (path: string) => void;
  onAttach: (path: string) => void;
  onStage: (path: string) => void;
  onUnstage: (path: string) => void;
  onDiscard: (path: string) => void;
  onStageAll: (paths: string[]) => void;
  onUnstageAll: (paths: string[]) => void;
  onToggleSection: (key: GitSectionKey) => void;
  onCommitInput: (value: string) => void;
  onCommit: () => void;
}

function headNode(o: GitListOpts, count: number): HTMLElement {
  const head = el("div", "git-head");
  const branchBox = el("span", "git-head-branch");
  branchBox.appendChild(icon("git-branch"));
  const name = el("span", "git-branch", o.branch || t("web.git.detached"));
  name.title = name.textContent || "";
  branchBox.appendChild(name);
  head.appendChild(branchBox);
  const countEl = el("span", "git-count", t("web.git.count", { count: String(count) }));
  head.appendChild(countEl);
  const acts = el("span", "git-head-acts");
  acts.appendChild(
    iconAction("git-refresh", "refresh", t("web.git.refresh"), o.onRefresh, o.busy),
  );
  head.appendChild(acts);
  return head;
}

function rowActs(o: GitListOpts, r: GitRow, staged: boolean): HTMLElement {
  const acts = el("span", "git-row-acts");
  acts.appendChild(iconAction("git-row-preview", "eye", t("web.git.preview"), () => o.onPreview(r.path), o.busy));
  acts.appendChild(iconAction("git-row-attach", "paperclip", t("web.git.attach"), () => o.onAttach(r.path), o.busy));
  if (staged) {
    acts.appendChild(
      iconAction("git-act-unstage", "minus", t("web.git.unstage"), () => o.onUnstage(r.path), o.busy),
    );
  } else {
    acts.appendChild(iconAction("git-act-stage", "plus", t("web.git.stage"), () => o.onStage(r.path), o.busy));
    if (isDiscardable(r)) {
      acts.appendChild(
        iconAction("git-act-discard", "undo", t("web.git.discard"), () => o.onDiscard(r.path), o.busy),
      );
    }
  }
  return acts;
}

function rowNode(o: GitListOpts, r: GitRow, staged: boolean): HTMLElement {
  const row = el("div", "git-row");
  const open = el("button", "git-open");
  open.type = "button";
  open.appendChild(statusBadge(statusGlyph(r, staged)));
  open.appendChild(pathNode(r));
  open.addEventListener("click", () => o.onOpenDiff(r.path, staged));
  row.appendChild(open);
  row.appendChild(rowActs(o, r, staged));
  return row;
}

function sectionNode(
  o: GitListOpts,
  key: GitSectionKey,
  titleKey: string,
  list: GitRow[],
  staged: boolean,
): HTMLElement | null {
  if (list.length === 0) return null;
  const sec = el("div", "git-sec git-sec-" + key);
  const bar = el("div", "git-sec-bar");
  const collapsed = o.collapsed[key];
  const head = el("button", "git-sec-head");
  head.type = "button";
  head.setAttribute("aria-expanded", collapsed ? "false" : "true");
  const chev = el("span", "git-sec-chev");
  chev.appendChild(icon(collapsed ? "chevron-right" : "chevron-down"));
  head.appendChild(chev);
  head.appendChild(el("span", "git-sec-title", t(titleKey)));
  head.appendChild(el("span", "git-sec-n", String(list.length)));
  head.addEventListener("click", () => o.onToggleSection(key));
  bar.appendChild(head);
  if (staged) {
    bar.appendChild(
      iconAction(
        "git-unstage-all",
        "minus",
        t("web.git.unstage_all", { count: String(list.length) }),
        () => o.onUnstageAll(list.map((r) => r.path)),
        o.busy,
      ),
    );
  } else {
    bar.appendChild(
      iconAction(
        "git-stage-all",
        "plus",
        t("web.git.stage_all", { count: String(list.length) }),
        () => o.onStageAll(list.map((r) => r.path)),
        o.busy,
      ),
    );
  }
  sec.appendChild(bar);
  const body = el("div", "git-sec-body" + (collapsed ? " collapsed" : ""));
  for (const r of list) body.appendChild(rowNode(o, r, staged));
  sec.appendChild(body);
  return sec;
}

function commitNode(o: GitListOpts, stagedCount: number): HTMLElement {
  const panel = el("div", "git-commit-panel");
  const head = el("div", "git-commit-head");
  head.appendChild(el("span", "git-commit-title", t("web.git.commit")));
  head.appendChild(el("span", "git-commit-n", t("web.git.staged_count", { count: String(stagedCount) })));
  panel.appendChild(head);
  const input = el("textarea", "git-commit-msg") as HTMLTextAreaElement;
  input.rows = 2;
  input.maxLength = 2000;
  input.placeholder = t("web.git.commit_placeholder");
  input.value = o.commitDraft;
  input.addEventListener("input", () => o.onCommitInput(input.value));
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      o.onCommit();
    }
  });
  panel.appendChild(input);
  const row = el("div", "git-commit-row");
  row.appendChild(el("span", "git-commit-hint", t("web.git.commit_hint")));
  const btn = el("button", "git-commit-btn", t("web.git.commit"));
  btn.type = "button";
  btn.disabled = o.busy;
  btn.addEventListener("click", () => o.onCommit());
  row.appendChild(btn);
  panel.appendChild(row);
  return panel;
}

function stateNode(cls: string, iconName: string, text: string, retry?: () => void): HTMLElement {
  const box = el("div", "git-state " + cls);
  const ico = el("span", "git-state-ico");
  ico.appendChild(icon(iconName));
  box.appendChild(ico);
  box.appendChild(el("span", "git-state-text", text));
  if (retry) {
    const btn = el("button", "git-state-retry", t("web.git.refresh"));
    btn.type = "button";
    btn.addEventListener("click", retry);
    box.appendChild(btn);
  }
  return box;
}

/** Builds the whole Changes list (header + sections + commit/empty/error states). */
export function buildGitListNode(o: GitListOpts): HTMLElement {
  const wrap = el("div", "git-list");
  if (o.failed) {
    wrap.appendChild(stateNode("git-state-err", "circle-alert", t("web.git.error"), o.onRefresh));
    return wrap;
  }
  if (!o.loaded) {
    wrap.appendChild(stateNode("git-state-loading", "loader-circle", t("web.git.loading")));
    return wrap;
  }
  if (!o.repo) {
    wrap.appendChild(stateNode("git-state-norepo", "git-branch", t("web.git.err_no_repo")));
    return wrap;
  }
  wrap.appendChild(headNode(o, o.rows.length));
  if (o.rows.length === 0) {
    wrap.appendChild(stateNode("git-state-empty", "circle-check", t("web.git.empty")));
  } else {
    const { unstaged, staged } = sectionsOf(o.rows);
    const s1 = sectionNode(o, "unstaged", "web.git.unstaged", unstaged, false);
    const s2 = sectionNode(o, "staged", "web.git.staged", staged, true);
    if (s1) wrap.appendChild(s1);
    if (s2) wrap.appendChild(s2);
    if (staged.length > 0) wrap.appendChild(commitNode(o, staged.length));
  }
  if (o.busy) wrap.appendChild(el("div", "git-busy", t("web.git.busy")));
  if (o.errorText) wrap.appendChild(el("div", "git-err", o.errorText));
  return wrap;
}
