// DOM for the Changes tab diff: toolbar (back / preview / attach to chat /
// A/B ⇄ unified switch) plus styled rows. All text goes through `el` /
// `textContent`, never innerHTML — diff lines are untrusted file content.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import {
  parseUnifiedDiff,
  buildSplitRows,
  type DiffLine,
  type SplitRow,
  type SplitRowKind,
} from "./git-diff.js";

export type DiffMode = "split" | "unified";

export interface DiffNodeOpts {
  path: string;
  text: string | null;
  note: string;
  mode: DiffMode;
  onBack: () => void;
  onPreview: (path: string) => void;
  onAttach: (path: string) => void;
  onMode: (mode: DiffMode) => void;
}

function iconButton(cls: string, iconName: string, labelKey: string, act: () => void): HTMLButtonElement {
  const btn = el("button", "linkbtn git-diff-act " + cls);
  btn.type = "button";
  const label = t(labelKey);
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.appendChild(icon(iconName));
  btn.addEventListener("click", act);
  return btn;
}

function toolHead(v: DiffNodeOpts): HTMLElement {
  const head = el("div", "git-diff-head");
  const back = el("button", "linkbtn git-back");
  back.type = "button";
  back.appendChild(icon("arrow-left"));
  back.appendChild(document.createTextNode(" " + t("web.git.back")));
  back.addEventListener("click", v.onBack);
  head.appendChild(back);
  const name = el("span", "git-diff-path", v.path);
  name.title = v.path;
  head.appendChild(name);
  const acts = el("span", "git-diff-acts");
  acts.appendChild(iconButton("git-diff-preview", "eye", "web.git.preview", () => v.onPreview(v.path)));
  acts.appendChild(iconButton("git-diff-attach", "paperclip", "web.git.attach", () => v.onAttach(v.path)));
  head.appendChild(acts);
  return head;
}

function modeSwitch(opts: DiffNodeOpts): HTMLElement {
  const box = el("div", "git-diff-modes");
  const defs: Array<[DiffMode, string, string]> = [
    ["split", "A/B", "web.git.mode_split"],
    ["unified", "Unified", "web.git.mode_unified"],
  ];
  for (const [mode, label, key] of defs) {
    const btn = el("button", "git-mode-btn" + (opts.mode === mode ? " on" : ""), label);
    btn.type = "button";
    btn.title = t(key);
    btn.setAttribute("aria-pressed", opts.mode === mode ? "true" : "false");
    btn.addEventListener("click", () => opts.onMode(mode));
    box.appendChild(btn);
  }
  return box;
}

function signOf(kind: SplitRowKind | DiffLine["kind"]): string {
  if (kind === "add") return "+";
  if (kind === "del") return "-";
  if (kind === "change") return "±";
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
    splitSide("git-old " + leftKind, r.oldNo, r.kind === "add" ? "" : signOf(r.kind === "change" ? "del" : r.kind), r.oldText, r.kind === "add"),
  );
  row.appendChild(
    splitSide("git-new " + rightKind, r.newNo, r.kind === "del" ? "" : signOf(r.kind === "change" ? "add" : r.kind), r.newText, r.kind === "del"),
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

/** Builds the whole diff view (or loading/note state) for the Changes tab. */
export function buildGitDiffNode(v: DiffNodeOpts): HTMLElement {
  const wrap = el("div", "git-diff-view");
  wrap.appendChild(toolHead(v));
  if (v.text === null) {
    wrap.appendChild(el("div", "fdim", t("web.git.loading")));
    return wrap;
  }
  if (v.note) {
    wrap.appendChild(el("div", "fdim", v.note));
    return wrap;
  }
  const rows = parseUnifiedDiff(v.text);
  if (!rows.length) {
    // Non-hunk payload (binary/empty diff): show raw text honestly.
    const pre = el("pre", "git-diff-pre", v.text);
    wrap.appendChild(pre);
    return wrap;
  }
  wrap.appendChild(modeSwitch(v));
  wrap.appendChild(v.mode === "split" ? renderSplit(rows) : renderUnified(rows));
  return wrap;
}
