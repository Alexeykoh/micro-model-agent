// HostBridge планировщика в serve: явная сессия, FIFO-ход, прерывание.
import { describe, expect, it } from "vitest";
import { createSchedulerHostBridge, type SchedulerHostDeps } from "../src/modules/service/scheduler-host";

function deps(patch: Partial<SchedulerHostDeps> = {}): SchedulerHostDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    isBusy: () => false,
    submitTurn: (text, sessionId) => {
      calls.push(`submit:${sessionId}:${text}`);
      return { ok: true, jobId: "job_1" };
    },
    whenFinished: async (jobId) => {
      calls.push(`finished:${jobId}`);
      return { jobId };
    },
    interrupt: (sessionId) => {
      calls.push(`interrupt:${sessionId}`);
      return true;
    },
    subscribeOutput: () => () => {},
    ...patch,
  };
}

describe("scheduler host bridge (serve)", () => {
  it("requires an explicit sessionId", async () => {
    const d = deps();
    const bridge = createSchedulerHostBridge(d);
    await expect(bridge.submit("hi")).rejects.toThrow("sessionId");
    expect(d.calls).toEqual([]);
  });

  it("dispatches through the service run path and waits for the turn", async () => {
    const d = deps();
    const bridge = createSchedulerHostBridge(d);
    const result = await bridge.submit("сводка", { sessionId: "s1" });
    expect(result).toEqual({ jobId: "job_1" });
    expect(d.calls).toEqual(["submit:s1:сводка", "finished:job_1"]);
  });

  it("rejects when the session queue is full", async () => {
    const d = deps({ submitTurn: () => ({ ok: false }) });
    const bridge = createSchedulerHostBridge(d);
    await expect(bridge.submit("hi", { sessionId: "s1" })).rejects.toThrow("could not be dispatched");
  });

  it("interrupts the last submitted session", async () => {
    const d = deps();
    const bridge = createSchedulerHostBridge(d);
    await bridge.submit("a", { sessionId: "s1" });
    await bridge.submit("b", { sessionId: "s2" });
    bridge.interrupt();
    expect(d.calls).toContain("interrupt:s2");
  });

  it("does nothing on interrupt before any submit", () => {
    const d = deps();
    createSchedulerHostBridge(d).interrupt();
    expect(d.calls).toEqual([]);
  });

  it("delegates busy state", () => {
    const bridge = createSchedulerHostBridge(deps({ isBusy: () => true }));
    expect(bridge.isBusy()).toBe(true);
  });
});
