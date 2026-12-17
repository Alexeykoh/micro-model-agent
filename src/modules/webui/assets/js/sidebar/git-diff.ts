// Pure unified-diff parsing for the Changes tab: rows with old/new line numbers
// and a side-by-side (A/B) projection. No DOM here, so tests can assert the
// pairing rules without a browser.
export type DiffLineKind = "ctx" | "add" | "del" | "hunk" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export type SplitRowKind = "ctx" | "change" | "del" | "add" | "hunk" | "meta";

export interface SplitRow {
  kind: SplitRowKind;
  oldNo: number | null;
  newNo: number | null;
  oldText: string;
  newText: string;
  text: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Parses `git diff --no-color` output into numbered lines (one file). */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const rows: DiffLine[] = [];
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of lines) {
    const hm = HUNK_RE.exec(raw);
    if (hm) {
      oldNo = Number(hm[1]);
      newNo = Number(hm[3]);
      inHunk = true;
      rows.push({ kind: "hunk", text: raw, oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      rows.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++ });
      continue;
    }
    if (raw.startsWith("-")) {
      rows.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null });
      continue;
    }
    if (raw.startsWith(" ")) {
      rows.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
      continue;
    }
    // Trailing blank split line and the client's truncation note are not diff
    // content; surface non-empty notes as meta and stop treating text as a hunk.
    if (raw === "") continue;
    rows.push({ kind: "meta", text: raw, oldNo: null, newNo: null });
    inHunk = false;
  }
  return rows;
}

/** Pairs deleted/added runs into old/new cells for A/B (side-by-side) view. */
export function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === "hunk" || line.kind === "meta") {
      out.push({ kind: line.kind, oldNo: null, newNo: null, oldText: "", newText: "", text: line.text });
      i++;
      continue;
    }
    if (line.kind === "ctx") {
      out.push({
        kind: "ctx",
        oldNo: line.oldNo,
        newNo: line.newNo,
        oldText: line.text,
        newText: line.text,
        text: line.text,
      });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && (lines[i].kind === "del" || lines[i].kind === "add")) {
      if (lines[i].kind === "del") dels.push(lines[i]);
      else adds.push(lines[i]);
      i++;
    }
    const count = Math.max(dels.length, adds.length);
    for (let j = 0; j < count; j++) {
      const d = dels[j] ?? null;
      const a = adds[j] ?? null;
      const kind: SplitRowKind = d && a ? "change" : d ? "del" : "add";
      out.push({
        kind,
        oldNo: d ? d.oldNo : null,
        newNo: a ? a.newNo : null,
        oldText: d ? d.text : "",
        newText: a ? a.text : "",
        text: "",
      });
    }
  }
  return out;
}
