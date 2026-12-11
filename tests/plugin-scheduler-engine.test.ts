// Движок планировщика: тики, overlap, timeout, изоляция, восстановление.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchedulerEngine } from "../src/modules/plugins/scheduler/scheduler";
import { readSchedulerFile, schedulerFilePath } from "../src/modules/plugins/scheduler/store";
import type { SchedulerLog, SchedulerTimers } from "../src/modules/plugins/scheduler/types";

function fakeTimers(): SchedulerTimers & { fireTimeout(id: unknown): void } {
  const timeouts = new Map<number, () => void>();
  let next = 0;
  return {
    setInterval: () => ++next,
    clearInterval: () => {},
    setTimeout: (fn) => { const id = ++next; timeouts.set(id, fn); return id; },
    clearTimeout: (id) => { timeouts.delete(id as number); },
    fireTimeout: (id) => timeouts.get(id as number)?.(),
  };
}

function setup(opts: { timers?: SchedulerTimers; configDir?: string } = {}) {
  const configDir = opts.configDir ?? mkdtempSync(join(tmpdir(), "mma-sched-engine-"));
  const events: string[] = [];
  const log: SchedulerLog = {
    diagnostic: (level, msg) => { events.push(`${level}:${msg}`); },
  };
  const engine = new SchedulerEngine({
    configDir,
    limits: { maxJobs: 10, minIntervalMs: 1000, lockStaleMs: 10_000 },
    log,
    forceOwner: true,
    timers: opts.timers,
  });
  return { engine, events, configDir };
}

describe("SchedulerEngine", () => {
  it("acquires the lock on start without forceOwner", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "mma-sched-lockpath-"));
    const engine = new SchedulerEngine({
      configDir,
      limits: { maxJobs: 10, minIntervalMs: 1000, lockStaleMs: 10_000 },
      log: { diagnostic: () => {} },
    });
    await engine.start();
    expect(engine.isOwner).toBe(true);
    await engine.stop();
  });

  it("registers, ticks and persists run counters", async () => {
    const { engine } = setup();
    await engine.start();
    let calls = 0;
    const key = engine.register({
      plugin: "daily", id: "digest", schedule: { every: "1m" },
      callback: () => { calls++; },
    });
    expect(key).toBe("daily.digest");
    expect(engine.list()[0].state).toBe("active");
    await engine.run("daily", "digest");
    expect(calls).toBe(1);
    expect(engine.list()[0].runs).toBe(1);
    expect(engine.list()[0].lastRunAt).toBeDefined();
    await engine.stop();
  });

  it("isolates callback errors and counts them", async () => {
    const { engine, events } = setup();
    await engine.start();
    engine.register({
      plugin: "daily", id: "bad", schedule: { every: "1m" },
      callback: () => { throw new Error("boom"); },
    });
    await expect(engine.run("daily", "bad")).resolves.toBeUndefined();
    expect(engine.list()[0].errors).toBe(1);
    expect(events.some((e) => e.includes("scheduler_tick_error"))).toBe(true);
    await engine.stop();
  });

  it("skips overlapping ticks when overlap is skip", async () => {
    const { engine } = setup();
    await engine.start();
    let resolve!: () => void;
    let calls = 0;
    engine.register({
      plugin: "daily", id: "slow", schedule: { every: "1m" },
      callback: () => { calls++; return new Promise<void>((r) => { resolve = r; }); },
    });
    const first = engine.run("daily", "slow");
    await engine.run("daily", "slow");
    expect(calls).toBe(1);
    resolve();
    await first;
    await engine.stop();
  });

  it("times out a hanging callback with injected timers", async () => {
    const timers = fakeTimers();
    const { engine } = setup({ timers });
    await engine.start();
    engine.register({
      plugin: "daily", id: "hang", schedule: { every: "1m" }, timeoutMs: 50,
      callback: () => new Promise<void>(() => {}),
    });
    const pending = engine.run("daily", "hang");
    const timeoutIds = [...new Set([1, 2, 3])];
    // Таймаут — последний зарегистрированный таймер; срабатываем все известные id.
    for (const id of timeoutIds) timers.fireTimeout(id);
    await pending;
    expect(engine.list()[0].errors).toBe(1);
    await engine.stop();
  });

  it("pauses, resumes, cancels and unloads owner jobs", async () => {
    const { engine } = setup();
    await engine.start();
    engine.register({ plugin: "p", id: "a", schedule: { every: "1m" }, callback: () => {} });
    engine.register({ plugin: "p", id: "b", schedule: { every: "1m" }, callback: () => {} });
    expect(engine.pause("p", "a")).toBe(true);
    expect(engine.list().find((j) => j.id === "a")?.state).toBe("paused");
    expect(engine.resume("p", "a")).toBe(true);
    expect(engine.cancel("p", "b")).toBe(true);
    expect(engine.list().map((j) => j.id)).toEqual(["a"]);
    engine.onUnload("p");
    expect(engine.list()).toEqual([]);
    await engine.stop();
  });

  it("restores records after restart as orphan until callback is re-registered", async () => {
    const { engine, configDir } = setup();
    await engine.start();
    engine.register({ plugin: "p", id: "a", schedule: { every: "1m" }, callback: () => {} });
    await engine.run("p", "a");
    await engine.stop();

    const second = setup({ configDir });
    await second.engine.start();
    expect(second.engine.list()[0].state).toBe("orphan");
    expect(second.engine.list()[0].runs).toBe(1);
    second.engine.register({ plugin: "p", id: "a", schedule: { every: "1m" }, callback: () => {} });
    expect(second.engine.list()[0].state).toBe("active");
    expect(second.engine.list()[0].runs).toBe(1);
    await second.engine.stop();
  });

  it("fails closed on a corrupted jobs file", async () => {
    const { engine, configDir } = setup();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(schedulerFilePath(configDir), "{broken", "utf8");
    await engine.start();
    expect(engine.list()).toEqual([]);
    expect(readSchedulerFile(schedulerFilePath(configDir), { maxJobs: 10, minIntervalMs: 1000 }).error).toBeDefined();
    await engine.stop();
  });
});
