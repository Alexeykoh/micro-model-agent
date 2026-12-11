// 7RT8E5 волна C: время прогона не сбрасывается при переключении вкладок.
// SSE `start` несёт `at`, а клиент читал `startedAt` — меты не было, и openRun
// брал Date.now(), обнуляя счётчик.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom();

const load = () => import("../src/modules/webui/assets/js/feed/subagent-buffer.js");

describe("subagent buffer: at → startedAt", () => {
  it("metaFor нормализует at из SSE start", async () => {
    const { metaFor } = await load();
    const meta = metaFor([{ kind: "start", at: 1000, task: "x" }], {});
    expect(meta.startedAt).toBe(1000);
  });

  it("REST startedAt имеет приоритет над at", async () => {
    const { metaFor } = await load();
    const meta = metaFor([{ kind: "start", at: 1000 }], { startedAt: 2000 });
    expect(meta.startedAt).toBe(2000);
  });

  it("живое SSE-событие даёт стабильную мету в sessionRuns", async () => {
    const { mergeEvent, sessionRuns, resetSubagentBuffers } = await load();
    resetSubagentBuffers();
    mergeEvent({ runId: "r1", seq: 1, kind: "start", at: 1000, sessionId: "s1", task: "t" });
    const runs = sessionRuns("s1");
    expect(runs).toHaveLength(1);
    expect(runs[0].startedAt).toBe(1000);
  });

  it("снапшот REST не ломается", async () => {
    const { mergeSnapshot, sessionRuns } = await load();
    mergeSnapshot({
      runId: "r2",
      startedAt: 5000,
      parentSessionId: "s2",
      events: [{ seq: 1, kind: "start", at: 1000 }],
    });
    expect(sessionRuns("s2")[0].startedAt).toBe(5000);
  });

  it("шапка считает секунды от at, а не от текущего времени", async () => {
    const { statusText } = await load();
    const text = statusText({ status: "running", startedAt: 1000 }, 1000, 61000);
    expect(text).toMatch(/1m|60s|59s/);
  });
});
