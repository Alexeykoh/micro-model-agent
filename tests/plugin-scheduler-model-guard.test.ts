// Guard вызовов модели из заданий: лимиты, явная сессия, события.
import { describe, expect, it } from "vitest";
import { guardHostBridge } from "../src/modules/plugins/scheduler/model-guard";
import type { HostBridge } from "../src/modules/types";

function bridge(calls: string[]): HostBridge {
  return {
    isBusy: () => false,
    submit: async (text, o) => { calls.push(`${text}:${o?.sessionId ?? "-"}`); return text; },
    interrupt: () => {},
  };
}

function log() {
  const events: string[] = [];
  return { events, sink: { diagnostic: (level: string, msg: string) => events.push(`${level}:${msg}`) } };
}

describe("model guard", () => {
  it("requires an explicit sessionId", async () => {
    const calls: string[] = [];
    const l = log();
    const guarded = guardHostBridge({
      hostBridge: bridge(calls), key: "p.job", maxPerRun: 3, maxPerHour: 20, log: l.sink,
    })!;
    await expect(guarded.submit("hi")).rejects.toThrow("sessionId");
    expect(calls).toEqual([]);
  });

  it("passes sessionId through and emits turn events", async () => {
    const calls: string[] = [];
    const l = log();
    const guarded = guardHostBridge({
      hostBridge: bridge(calls), key: "p.job", sessionId: "s1",
      maxPerRun: 3, maxPerHour: 20, log: l.sink,
    })!;
    await guarded.submit("hi");
    expect(calls).toEqual(["hi:s1"]);
    expect(l.events.some((e) => e.includes("scheduler_turn_started"))).toBe(true);
    expect(l.events.some((e) => e.includes("scheduler_turn_finished"))).toBe(true);
  });

  it("enforces per-run and per-hour limits", async () => {
    const calls: string[] = [];
    const l = log();
    const guarded = guardHostBridge({
      hostBridge: bridge(calls), key: "p.job", sessionId: "s1",
      maxPerRun: 2, maxPerHour: 3, log: l.sink,
    })!;
    await guarded.submit("1");
    await guarded.submit("2");
    await expect(guarded.submit("3")).rejects.toThrow("per run");
    expect(calls).toHaveLength(2);
  });

  it("enforces the hourly limit across runs", async () => {
    const calls: string[] = [];
    const l = log();
    const guarded = guardHostBridge({
      hostBridge: bridge(calls), key: "p.job", sessionId: "s1",
      maxPerRun: 10, maxPerHour: 2, log: l.sink, now: () => 0,
    })!;
    await guarded.submit("1");
    await guarded.submit("2");
    await expect(guarded.submit("3")).rejects.toThrow("per hour");
    expect(calls).toHaveLength(2);
  });

  it("returns undefined without a host bridge", () => {
    expect(guardHostBridge({
      hostBridge: undefined, key: "p.job", maxPerRun: 3, maxPerHour: 20, log: log().sink,
    })).toBeUndefined();
  });
});
