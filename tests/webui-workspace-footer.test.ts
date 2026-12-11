// DOM coverage for the footer line under the composer: workspace path, MoE mode
// chip and agent version. The renderer is a leaf module taking its element as an
// argument, so the test needs no `dom.js` (whose element handles are captured
// once per process and would leak between test files).
// `bun test` doesn't apply vitest's environment docblock, so happy-dom is wired
// manually (tests/helpers/happy-dom.ts).
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom("");
const { renderFooter } = await import("../src/modules/webui/assets/js/footer.js");

const make = (tag: string, cls: string, text: string): HTMLElement => {
  const el = win.document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
};

let line: HTMLElement;
beforeEach(() => {
  line = win.document.createElement("div");
  line.className = "ws-line";
  line.hidden = true;
  win.document.body.appendChild(line);
});

const draw = (input: Partial<Parameters<typeof renderFooter>[1]> = {}) =>
  renderFooter(line, { dirLabel: "dir", ...input }, make);

describe("workspace footer line", () => {
  it("renders dir + path and the version", () => {
    draw({ workspace: "E:\\projects\\demo", version: "2.29.1" });
    expect(line.hidden).toBe(false);
    expect(line.querySelector(".ws-k")?.textContent).toBe("dir");
    expect(line.querySelector(".ws-v")?.textContent).toBe("E:\\projects\\demo");
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 2.29.1");
    expect(line.querySelector(".ws-ver")?.getAttribute("title")).toBe("micro-models-agent 2.29.1");
  });

  it("renders the release codename as a separate badge next to the version", () => {
    draw({
      version: "0.26.6",
      codename: "Service way",
      codenameTitle: "release codename for 0.26.6",
    });
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 0.26.6");
    expect(line.querySelector(".ws-ver")?.getAttribute("title")).toBe(
      "micro-models-agent 0.26.6",
    );
    const badge = line.querySelector(".ws-codename");
    expect(badge?.textContent).toBe("Service way");
    expect(badge?.getAttribute("title")).toBe("release codename for 0.26.6");
  });

  it("rebuilds when the codename changes and drops the badge when it is gone", () => {
    draw({ version: "0.26.6", codename: "Service way" });
    const first = line.querySelector(".ws-codename");
    draw({ version: "0.26.6", codename: "Service way" });
    expect(line.querySelector(".ws-codename")).toBe(first);
    draw({ version: "0.26.6", codename: null });
    expect(line.querySelector(".ws-codename")).toBeNull();
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 0.26.6");
  });

  it("shows a lock + tooltip when DLP hides the workspace path", () => {
    draw({
      workspaceHidden: true,
      workspaceTitle: "hidden by data policy",
      version: "2.29.1",
    });
    expect(line.hidden).toBe(false);
    expect(line.querySelector(".ws-k")?.textContent).toBe("dir");
    expect(line.querySelector(".ws-v")).toBeNull();
    const lock = line.querySelector(".ws-lock");
    // Lucide lock SVG, not an emoji glyph; the explanation is the tooltip.
    expect(lock?.querySelector("svg")).not.toBeNull();
    expect(lock?.textContent).toBe("");
    expect(lock?.getAttribute("title")).toBe("hidden by data policy");
  });

  it("shows the version even without a workspace path", () => {
    draw({ version: "2.29.0" });
    expect(line.hidden).toBe(false);
    expect(line.querySelector(".ws-k")).toBeNull();
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 2.29.0");
  });

  it("hides the line when there is nothing to show", () => {
    draw({});
    expect(line.hidden).toBe(true);
    expect(line.children.length).toBe(0);
  });

  it("rebuilds when the version changes but not on an identical snapshot", () => {
    draw({ workspace: "E:\\p", version: "2.29.1" });
    draw({ workspace: "E:\\p", version: "2.29.1" });
    const first = line.querySelector(".ws-ver");
    expect(line.children.length).toBe(3);

    draw({ workspace: "E:\\p", version: "2.30.0" });
    expect(line.querySelector(".ws-ver")).not.toBe(first);
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 2.30.0");
  });

  it("has no MoE chip (the second execution path was removed)", () => {
    // MoE removed 2026-10-12: the footer carries path, version and update chip.
    draw({ workspace: "E:\\p", version: "2.29.1" });
    expect(line.querySelector(".ws-moe")).toBeNull();
    // dir label + workspace path + version, and nothing for a mode chip.
    expect(line.children.length).toBe(3);
  });

  it("shows an update chip with the new version and the install hint", () => {
    draw({
      workspace: "E:\\p",
      version: "2.36.0",
      updateAvailable: { current: "2.36.0", latest: "2.37.0" },
      updateTitle: "npm install -g micro-models-agent@2.37.0",
    });
    expect(line.hidden).toBe(false);
    const chip = line.querySelector(".ws-upd");
    expect(chip?.textContent).toBe("↑ 2.37.0");
    expect(chip?.getAttribute("title")).toBe("npm install -g micro-models-agent@2.37.0");
    // Installed version stays next to it: "newer is available / this is yours".
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 2.36.0");
  });

  it("keeps the update chip visible without a workspace path", () => {
    draw({ updateAvailable: { current: "2.36.0", latest: "2.37.0" } });
    expect(line.hidden).toBe(false);
    expect(line.querySelector(".ws-upd")?.textContent).toBe("↑ 2.37.0");
  });

  it("drops the update chip once the notice is gone", () => {
    draw({ version: "2.37.0", updateAvailable: { current: "2.36.0", latest: "2.37.0" } });
    expect(line.querySelector(".ws-upd")).not.toBeNull();

    draw({ version: "2.37.0" });
    expect(line.querySelector(".ws-upd")).toBeNull();
  });

  it("shows path, update chip and version together", () => {
    draw({
      workspace: "E:\\p",
      version: "2.36.0",
      updateAvailable: { current: "2.36.0", latest: "2.37.0" },
    });
    expect(line.querySelector(".ws-upd")?.textContent).toBe("↑ 2.37.0");
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 2.36.0");
    expect(line.children.length).toBe(4);
  });

  it("renders the branch chip with the inheritance chain as arrows", () => {
    draw({
      git: { repo: true, branch: "feat/x", dirty: 0, chain: ["main", "dev"] },
      gitLabels: { changes: "changes", detached: "detached" },
    });
    const chip = line.querySelector(".gchip-branch");
    // Сухо, стрелками: путь от корня до текущей ветки прямо на чипе.
    expect(chip?.textContent).toBe("⎇ main → dev → feat/x");
    expect(chip?.getAttribute("title")).toContain("branch: feat/x");
    expect(chip?.getAttribute("title")).toContain("from: main → dev → feat/x");
  });

  it("falls back to base → branch when only the direct parent is known", () => {
    draw({ git: { repo: true, branch: "feat", base: "dev" }, gitLabels: { changes: "c", detached: "d" } });
    expect(line.querySelector(".gchip-branch")?.textContent).toBe("⎇ dev → feat");
  });

  it("keeps the plain branch chip when the base is unknown or detached", () => {
    draw({ git: { repo: true, branch: "solo" }, gitLabels: { changes: "c", detached: "d" } });
    expect(line.querySelector(".gchip-branch")?.textContent).toBe("⎇ solo");
    draw({ git: { repo: true, branch: "abc123", detached: true, chain: ["main"] }, gitLabels: { changes: "c", detached: "det" } });
    expect(line.querySelector(".gchip-branch")?.textContent).toBe("⎇ det@abc123");
  });

  it("marks a local dev build with a short build id", () => {
    draw({ version: "0.23.0", dev: true, devLabel: "dev #a1b2c", devTitle: "local dev build" });
    const dev = line.querySelector(".ws-dev");
    expect(dev?.textContent).toBe("dev #a1b2c");
    expect(dev?.getAttribute("title")).toBe("local dev build");
    expect(line.querySelector(".ws-ver")?.textContent).toBe("mma 0.23.0");
  });

  it("falls back to plain dev when no build id is provided", () => {
    draw({ dev: true });
    expect(line.querySelector(".ws-dev")?.textContent).toBe("dev");
  });

  it("shows the dev marker without a version and rebuilds when it disappears", () => {
    draw({ dev: true });
    expect(line.hidden).toBe(false);
    expect(line.querySelector(".ws-dev")).not.toBeNull();

    draw({ version: "0.23.0" });
    expect(line.querySelector(".ws-dev")).toBeNull();
  });
});
