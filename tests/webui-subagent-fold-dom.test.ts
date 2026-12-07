// 7RT8E5 волна B: вид субагента сворачивает шаги и показывает файлы кликабельно.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const HTML = `<div id="msgs"><div class="feed"></div></div><div class="srun-body"></div>`;

describe("вид субагента: свёртка и файловые строки", () => {
  it("файловый тул даёт кликабельную filerow и попадает в группу", async () => {
    setupHappyDom(HTML);
    await import("../src/modules/webui/assets/js/feed/activity-group.js");
    const { makeRunRender, renderRunEvent } = await import(
      "../src/modules/webui/assets/js/feed/subagent-render.js"
    );
    const body = document.querySelector(".srun-body") as HTMLElement;
    const r = makeRunRender(body);

    renderRunEvent(r, {
      kind: "tool_start",
      tool: "read_file",
      callId: "c1",
      args: { path: "src/core/agent.ts" },
    });

    const row = body.querySelector(".filerow");
    expect(row).not.toBeNull();
    const link = row?.querySelector("a.path") as HTMLAnchorElement | null;
    expect(link?.getAttribute("href")).toBe("/api/file?path=src%2Fcore%2Fagent.ts");
    expect(body.querySelector(".act")).toBeNull();
    expect(body.querySelector(".group-sum")).not.toBeNull();

    renderRunEvent(r, { kind: "tool_end", callId: "c1", success: true, durationMs: 12 });
    expect(row?.querySelector(".st")?.textContent).toContain("✓");
    expect(body.querySelectorAll(".filerow")).toHaveLength(1);
  });

  it("обычный тул сворачивается, а end закрывает группу", async () => {
    setupHappyDom(HTML);
    await import("../src/modules/webui/assets/js/feed/activity-group.js");
    const { makeRunRender, renderRunEvent } = await import(
      "../src/modules/webui/assets/js/feed/subagent-render.js"
    );
    const body = document.querySelector(".srun-body") as HTMLElement;
    const r = makeRunRender(body);

    renderRunEvent(r, { kind: "tool_start", tool: "bash", callId: "c2", args: { command: "ls" } });
    expect(body.querySelector(".act")).not.toBeNull();
    expect(body.querySelector(".group-sum")).not.toBeNull();

    renderRunEvent(r, { kind: "end", status: "done", iterations: 1 });
    const detail = body.querySelector(".group-detail") as HTMLElement | null;
    expect(detail).not.toBeNull();
    expect(detail?.classList.contains("hidden")).toBe(true);
  });
});
