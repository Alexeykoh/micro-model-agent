// W5 волна 3: заполнение контекста субагента в веб-поверхностях.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom();

const load = () => import("../src/modules/webui/assets/js/feed/subagent-buffer.js");

describe("контекст субагента в буфере", () => {
  it("context-событие обновляет мету, REST startedAt не перезаписывается", async () => {
    const { mergeEvent, mergeSnapshot, sessionRuns, runContext, contextPercent } = await load();
    mergeEvent({ runId: "ctx1", seq: 1, kind: "start", at: 1000, sessionId: "s1", task: "t" });
    mergeEvent({ runId: "ctx1", seq: 2, kind: "context", at: 1100, used: 8192, limit: 32768 });
    mergeSnapshot({ runId: "ctx1", startedAt: 900, parentSessionId: "s1", events: [] });
    const meta = sessionRuns("s1")[0];
    expect(meta.startedAt).toBe(900);
    expect(runContext(meta)).toEqual({ used: 8192, limit: 32768 });
    expect(contextPercent({ used: 8192, limit: 32768 })).toBe(25);
  });

  it("без данных runContext возвращает null", async () => {
    const { runContext } = await load();
    expect(runContext({})).toBeNull();
  });
});

describe("чип в шапке вида", () => {
  it("появляется с контекстом и скрывается без него", async () => {
    const { buildRunShell, applyRunHeader } = await import(
      "../src/modules/webui/assets/js/feed/subagent-view.js"
    );
    const shell = buildRunShell(() => {}, () => {});
    applyRunHeader(shell, "ctx2", { status: "running", context: { used: 8192, limit: 32768 } }, 1000, false);
    expect(shell.ctx.hidden).toBe(false);
    expect(shell.ctx.textContent).toContain("web.subagent.context");
    applyRunHeader(shell, "ctx2", { status: "running" }, 1000, false);
    expect(shell.ctx.hidden).toBe(true);
  });
});
