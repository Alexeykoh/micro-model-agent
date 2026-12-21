// Shared git-status helpers for the Changes tab: status glyphs/labels, path
// rendering and staged/unstaged grouping. Pure DOM helpers, no state.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";

export interface GitRow {
  path: string;
  index: string;
  worktree: string;
  oldPath?: string;
}

export const isStagedRow = (r: GitRow): boolean => r.index !== " " && r.index !== "?";
export const isBothRow = (r: GitRow): boolean => isStagedRow(r) && r.worktree !== " ";

/** Discard touches only tracked unstaged modifications (not untracked/staged). */
export function isDiscardable(r: GitRow): boolean {
  const tracked = r.index === " " || r.index === "M" || r.index === "D";
  return tracked && (r.worktree === "M" || r.worktree === "D");
}

/** Status letter for the view: staged side uses index, unstaged uses worktree. */
export function statusGlyph(r: GitRow, staged: boolean): string {
  const raw = staged ? r.index : r.worktree === " " ? r.index : r.worktree;
  return raw === "?" ? "U" : raw.trim() || "M";
}

/** CSS modifier class: m/a/d/r/u/c. */
export function statusClass(glyph: string): string {
  const c = glyph.toLowerCase();
  return c === "?" || c === "u" ? "u" : c;
}

/** i18n key describing the status letter for a tooltip. */
export function statusLabelKey(glyph: string): string {
  const map: Record<string, string> = {
    M: "web.git.st_m",
    A: "web.git.st_a",
    D: "web.git.st_d",
    R: "web.git.st_r",
    U: "web.git.st_u",
    C: "web.git.st_c",
  };
  return map[glyph] || "web.git.st_m";
}

/** Status badge (letter + tinted box) with a localized tooltip. */
export function statusBadge(glyph: string): HTMLElement {
  const cls = statusClass(glyph);
  const badge = el("span", `git-st st-${cls}`, glyph);
  badge.title = t(statusLabelKey(glyph));
  badge.setAttribute("aria-label", badge.title);
  return badge;
}

/** Directory (dim) + basename (emphasis); rename shows `old -> path`. */
export function pathNode(row: Pick<GitRow, "path" | "oldPath">, cls = "git-path"): HTMLElement {
  const box = el("span", cls);
  box.title = row.oldPath ? `${row.oldPath} → ${row.path}` : row.path;
  if (row.oldPath) {
    box.appendChild(el("span", "git-path-dir", row.oldPath));
    box.appendChild(el("span", "git-path-arrow", " → "));
    box.appendChild(el("span", "git-path-name", row.path));
    return box;
  }
  const cut = row.path.lastIndexOf("/");
  if (cut > 0) {
    box.appendChild(el("span", "git-path-dir", row.path.slice(0, cut + 1)));
    box.appendChild(el("span", "git-path-name", row.path.slice(cut + 1)));
  } else {
    box.appendChild(el("span", "git-path-name", row.path));
  }
  return box;
}

/** Split changed files into the two sections shown in the Changes list. */
export function sectionsOf(rows: GitRow[]): { unstaged: GitRow[]; staged: GitRow[] } {
  return {
    unstaged: rows.filter((r) => !isStagedRow(r) || r.index === "?"),
    staged: rows.filter((r) => isStagedRow(r) || isBothRow(r)),
  };
}

/** Small square icon button used by row/diff/header actions. */
export function iconAction(
  cls: string,
  iconName: string,
  label: string,
  act: () => void,
  disabled = false,
): HTMLButtonElement {
  const btn = el("button", "git-icon-btn " + cls);
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.disabled = disabled;
  btn.appendChild(icon(iconName));
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!btn.disabled) act();
  });
  return btn;
}
