// Changes tab diff: unified parser → A/B side-by-side rows, styled toolbar
// actions (preview as chat, attach path to chat) and unified/split switch.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom("");
const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.dicts = {
  en: {
    "web.git.back": "back",
    "web.git.loading": "reading git:",
    "web.git.preview": "Open in preview",
    "web.git.attach": "Add to chat",
    "web.git.mode_split": "A/B",
    "web.git.mode_unified": "Unified",
    "web.git.col_old": "A · before",
    "web.git.col_new": "B · after",
  },
};

const { parseUnifiedDiff, buildSplitRows } = await import(
  "../src/modules/webui/assets/js/sidebar/git-diff.js"
);
const { buildGitDiffNode } = await import(
  "../src/modules/webui/assets/js/sidebar/git-diff-view.js"
);

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 3;
+const d = 4;
`;

describe("Changes tab diff parser", () => {
  it("numbers old/new lines and keeps context", () => {
    const lines = parseUnifiedDiff(DIFF);
    expect(lines[0]).toMatchObject({ kind: "hunk", text: "@@ -1,4 +1,4 @@" });
    expect(lines[1]).toMatchObject({ kind: "ctx", oldNo: 1, newNo: 1, text: "const a = 1;" });
    expect(lines[2]).toMatchObject({ kind: "del", oldNo: 2, newNo: null, text: "const b = 2;" });
    expect(lines[3]).toMatchObject({ kind: "add", oldNo: null, newNo: 2, text: "const b = 3;" });
  });

  it("pairs a delete+add run into one A/B change row and leaves extras empty", () => {
    const rows = buildSplitRows(parseUnifiedDiff(DIFF));
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual(["hunk", "ctx", "change", "ctx", "add"]);
    const change = rows[2];
    expect(change).toMatchObject({
      oldNo: 2,
      newNo: 2,
      oldText: "const b = 2;",
      newText: "const b = 3;",
    });
    const add = rows[4];
    expect(add).toMatchObject({ oldNo: null, newNo: 4, oldText: "", newText: "const d = 4;" });
  });

  it("surfaces a client truncation note as meta and ignores trailing blanks", () => {
    const rows = parseUnifiedDiff(DIFF + "\n\ndiff truncated - file too large");
    expect(rows[rows.length - 1]).toMatchObject({ kind: "meta", text: "diff truncated - file too large" });
  });
});

describe("Changes tab diff view", () => {
  const base = () => {
    const calls: string[] = [];
    const node = buildGitDiffNode({
      path: "src/a.ts",
      text: DIFF,
      note: "",
      mode: "split",
      onBack: () => calls.push("back"),
      onPreview: (p) => calls.push("preview:" + p),
      onAttach: (p) => calls.push("attach:" + p),
      onMode: (m) => calls.push("mode:" + m),
    });
    win.document.body.replaceChildren(node);
    return { node, calls };
  };

  it("renders an A/B side-by-side diff with line numbers and change colours", () => {
    const { node } = base();
    expect(node.querySelector(".git-diff-path")?.textContent).toBe("src/a.ts");
    expect(node.querySelector(".git-split")).toBeTruthy();
    expect(node.querySelectorAll(".git-col-head").length).toBe(2);
    const change = node.querySelector(".git-srow-change");
    expect(change?.querySelector(".git-old.del .git-code")?.textContent).toBe("const b = 2;");
    expect(change?.querySelector(".git-new.add .git-code")?.textContent).toBe("const b = 3;");
    expect(change?.querySelector(".git-old .git-ln")?.textContent).toBe("2");
    expect(change?.querySelector(".git-new .git-ln")?.textContent).toBe("2");
    const add = node.querySelector(".git-srow-add");
    expect(add?.querySelector(".git-old.empty")).toBeTruthy();
    expect(node.querySelector(".git-hunk")?.textContent).toBe("@@ -1,4 +1,4 @@");
  });

  it("switches between A/B and unified, and wired toolbar actions fire", () => {
    const { node, calls } = base();
    (node.querySelector(".git-diff-preview") as HTMLButtonElement).click();
    (node.querySelector(".git-diff-attach") as HTMLButtonElement).click();
    (node.querySelectorAll(".git-mode-btn")[1] as HTMLButtonElement).click();
    (node.querySelector(".git-back") as HTMLButtonElement).click();
    expect(calls).toEqual(["preview:src/a.ts", "attach:src/a.ts", "mode:unified", "back"]);
  });

  it("unified mode renders +/- rows with both line-number columns", () => {
    const node = buildGitDiffNode({
      path: "src/a.ts",
      text: DIFF,
      note: "",
      mode: "unified",
      onBack: () => {},
      onPreview: () => {},
      onAttach: () => {},
      onMode: () => {},
    });
    expect(node.querySelector(".git-unified")).toBeTruthy();
    expect(node.querySelector(".git-urow-del .git-code")?.textContent).toBe("const b = 2;");
    expect(node.querySelector(".git-urow-add .git-code")?.textContent).toBe("const b = 3;");
    const addRows = node.querySelectorAll(".git-urow-add");
    expect(addRows.length).toBe(2);
    expect(addRows[0].querySelector(".git-ln-new")?.textContent).toBe("2");
    expect(addRows[1].querySelector(".git-ln-new")?.textContent).toBe("4");
  });

  it("keeps preview/attach available for untracked files with a note", () => {
    const node = buildGitDiffNode({
      path: "new.ts",
      text: "",
      note: "untracked file - no diff to show yet",
      mode: "split",
      onBack: () => {},
      onPreview: () => {},
      onAttach: () => {},
      onMode: () => {},
    });
    expect(node.querySelector(".git-diff-preview")).toBeTruthy();
    expect(node.querySelector(".git-diff-attach")).toBeTruthy();
    expect(node.textContent).toContain("untracked file");
  });

  it("renders untrusted diff text as text, never markup", () => {
    const node = buildGitDiffNode({
      path: "x.html",
      text: "@@ -1,1 +1,1 @@\n+<img src=x onerror=alert(1)>",
      note: "",
      mode: "unified",
      onBack: () => {},
      onPreview: () => {},
      onAttach: () => {},
      onMode: () => {},
    });
    expect(node.querySelector("img")).toBeNull();
    expect(node.querySelector(".git-code")?.textContent).toContain("<img src=x");
  });
});
