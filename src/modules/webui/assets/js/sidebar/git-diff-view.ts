// DOM for the Changes diff view: header (back / path / stage toggle / preview /
// attach), meta bar (status, +/- stats, inline/split switch) and styled rows.
// All text goes through `el` / `textContent`, never innerHTML.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import {
  parseUnifiedDiff,
  buildSplitRows,
  type DiffLine,
  type SplitRow,
  type SplitRowKind,
} from "./git-diff.js";
import { iconAction, pathNode, statusBadge, statusLabelKey } from "./git-format.js";
import type { GitActionName } from "./git-actions.js";

export type DiffMode = "split" | "unified";

export interface DiffNodeOpts {
  path: string;
  text: string | null;
  note: string;
  mode: DiffMode;
  status?: string;
  stageAction?: GitActionName | null;
  busy?: boolean;
  onStageToggle?: () => void;
  onBack: () => void;
  onPreview: (path: string) => void;
  onAttach: (path: string) => void;
  onMode: (mode: DiffMode) => void;
}

function toolHead(v: DiffNodeOpts): HTMLElement {
  const head = el("div", "git-diff-head");
  const back = el("button", "linkbtn git-back");
  back.type = "button";
  back.title = t("web.git.back");
  back.appendChild(icon("arrow-left"));
  back.appendChild(document.createTextNode(" " + t("web.git.back")));
  back.addEventListener("click", v.onBack);
  head.appendChild(back);
  head.appendChild(pathNode({ path: v.path }, "git-diff-path"));
  const acts = el("span", "git-diff-acts");
  if (v.stageAction && v.onStageToggle) {
    const stageLabel = t(v.stageAction === "stage" ? "web.git.stage" : "web.git.unstage");
    acts.appendChild(
      iconAction(
        "git-diff-stage",
        v.stageAction === "stage" ? "plus" : "minus",
        stageLabel,
        v.onStageToggle,
        Boolean(v.busy),
      ),
    );
  }
  acts.appendChild(iconAction("git-diff-preview", "eye", t("web.git.preview"), () => v.onPreview(v.path)));
  acts.appendChild(iconAction("git-diff-attach", "paperclip", t("web.git.attach"), () => v.onAttach(v.path)));
  head.appendChild(acts);
  return head;
}

function modeSwitch(opts: DiffNodeOpts): HTMLElement {
  const box = el("div", "git-diff-modes");
  const defs: Array<[DiffMode, string, string, string]> = [
    ["split", "web.git.mode_split_short", "web.git.mode_split", "split"],
    ["unified", "web.git.mode_unified_short", "web.git.mode_unified", "unified"],
  ];
  for (const [mode, labelKey, titleKey, fallback] of defs) {
    const label = t(labelKey);
    const btn = el("button", "git-mode-btn" + (opts.mode === mode ? " on" : ""), label === labelKey ? fallback : label);
    btn.type = "button";
    btn.title = t(titleKey);
    btn.setAttribute("aria-pressed", opts.mode === mode ? "true" : "false");
    btn.addEventListener("click", () => opts.onMode(mode));
    box.appendChild(btn);
  }
  return box;
}

function signOf(kind: SplitRowKind | DiffLine["kind"]): string {
  if (kind === "add") return "+";
  if (kind === "del") return "-";
  if (kind === "change") return "+";
  return "";
}

function splitSide(cls: string, no: number | null, sign: string, text: string, empty: boolean): HTMLElement {
  const side = el("div", "git-side " + cls + (empty ? " empty" : ""));
  side.appendChild(el("span", "git-ln", no == null ? "" : String(no)));
  side.appendChild(el("span", "git-sign", sign));
  side.appendChild(el("code", "git-code", text));
  return side;
}

function splitRow(r: SplitRow): HTMLElement {
  if (r.kind === "hunk") return el("div", "git-hunk", r.text);
  if (r.kind === "meta") return el("div", "git-meta-line", r.text);
  const row = el("div", "git-srow git-srow-" + r.kind);
  const leftKind = r.kind === "add" ? "empty" : r.kind === "del" ? "del" : r.kind === "change" ? "del" : "ctx";
  const rightKind = r.kind === "del" ? "empty" : r.kind === "add" ? "add" : r.kind === "change" ? "add" : "ctx";
  row.appendChild(
    splitSide(
      "git-old " + leftKind,
      r.oldNo,
      r.kind === "add" ? "" : signOf(r.kind === "change" ? "del" : r.kind),
      r.oldText,
      r.kind === "add",
    ),
  );
  row.appendChild(
    splitSide(
      "git-new " + rightKind,
      r.newNo,
      r.kind === "del" ? "" : signOf(r.kind === "change" ? "add" : r.kind),
      r.newText,
      r.kind === "del",
    ),
  );
  return row;
}

function renderSplit(rows: DiffLine[]): HTMLElement {
  const box = el("div", "git-split");
  const cols = el("div", "git-split-cols");
  cols.appendChild(el("span", "git-col-head", t("web.git.col_old")));
  cols.appendChild(el("span", "git-col-head", t("web.git.col_new")));
  box.appendChild(cols);
  for (const row of buildSplitRows(rows)) box.appendChild(splitRow(row));
  return box;
}

function unifiedRow(l: DiffLine): HTMLElement {
  if (l.kind === "hunk") return el("div", "git-hunk", l.text);
  if (l.kind === "meta") return el("div", "git-meta-line", l.text);
  const row = el("div", "git-urow git-urow-" + l.kind);
  row.appendChild(el("span", "git-ln git-ln-old", l.oldNo == null ? "" : String(l.oldNo)));
  row.appendChild(el("span", "git-ln git-ln-new", l.newNo == null ? "" : String(l.newNo)));
  row.appendChild(el("span", "git-sign", l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "));
  row.appendChild(el("code", "git-code", l.text));
  return row;
}

function renderUnified(rows: DiffLine[]): HTMLElement {
  const box = el("div", "git-unified");
  for (const row of rows) box.appendChild(unifiedRow(row));
  return box;
}

function metaBar(v: DiffNodeOpts, rows: DiffLine[]): HTMLElement {
  const bar = el("div", "git-diff-meta");
  if (v.status) {
    bar.appendChild(statusBadge(v.status));
    const label = t(statusLabelKey(v.status));
    if (label !== statusLabelKey(v.status)) bar.appendChild(el("span", "git-diff-status", label));
  }
  let adds = 0;
  let dels = 0;
  for (const row of rows) {
    if (row.kind === "add") adds++;
    else if (row.kind === "del") dels++;
  }
  if (adds > 0) bar.appendChild(el("span", "git-stat-add", "+" + adds));
  if (dels > 0) bar.appendChild(el("span", "git-stat-del", "-" + dels));
  bar.appendChild(modeSwitch(v));
  return bar;
}

function stateNote(cls: string, iconName: string, text: string): HTMLElement {
  const box = el("div", "git-state " + cls);
  const ico = el("span", "git-state-ico");
  ico.appendChild(icon(iconName));
  box.appendChild(ico);
  box.appendChild(el("span", "git-state-text", text));
  return box;
}

/** Builds the whole diff view (or loading/note state) for the Changes tab. */
export function buildGitDiffNode(v: DiffNodeOpts): HTMLElement {
  const wrap = el("div", "git-diff-view");
  wrap.appendChild(toolHead(v));
  if (v.text === null) {
    wrap.appendChild(stateNote("git-state-loading", "loader-circle", t("web.git.loading")));
    return wrap;
  }
  if (v.note) {
    wrap.appendChild(stateNote("git-diff-note", "info", v.note));
    return wrap;
  }
  const rows = parseUnifiedDiff(v.text);
  if (!rows.length) {
    const pre = el("pre", "git-diff-pre", v.text);
    wrap.appendChild(pre);
    return wrap;
  }
  wrap.appendChild(metaBar(v, rows));
  wrap.appendChild(v.mode === "split" ? renderSplit(rows) : renderUnified(rows));
  return wrap;
}
