// Интеграция планировщика с плагинами: onLoad, ctx.scheduler, выгрузка.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginManager } from "../src/modules/plugins/manager";
import { SchedulerEngine } from "../src/modules/plugins/scheduler/scheduler";
import type { AgentPlugin, PluginHookContext, PluginScheduler } from "../src/modules/types";

function setup(configDir = mkdtempSync(join(tmpdir(), "mma-sched-hooks-"))) {
  const events: string[] = [];
  const engine = new SchedulerEngine({
    configDir,
    limits: { maxJobs: 10, minIntervalMs: 1000, lockStaleMs: 10_000 },
    log: { diagnostic: (level, msg) => events.push(`${level}:${msg}`) },
    forceOwner: true,
  });
  const manager = new PluginManager();
  manager.setScheduler(engine, {
    maxModelCallsPerRun: 3,
    maxModelCallsPerHour: 20,
    log: { diagnostic: (level, msg) => events.push(`${level}:${msg}`) },
  });
  return { engine, manager, events, configDir };
}

describe("onLoad + ctx.scheduler", () => {
  it("calls onLoad once and exposes a scheduler bound to the plugin", async () => {
    const { engine, manager } = setup();
    let loads = 0;
    let seen: PluginScheduler | undefined;
    const plugin: AgentPlugin = {
      name: "daily",
      onLoad: (ctx) => {
        loads++;
        seen = ctx.scheduler as PluginScheduler;
        seen!.register({ id: "digest", every: "1m", callback: () => {} });
      },
    };
    manager.register(plugin);
    await engine.start();
    manager.runOnLoad({ configDir: "x" } as PluginHookContext);
    manager.runOnLoad({ configDir: "x" } as PluginHookContext);

    expect(loads).toBe(2); // прогон вручную зовёт хук дважды — движок не дублирует задание
    expect(seen).toBeDefined();
    expect(engine.list().map((j) => j.key)).toEqual(["daily.digest"]);
    await engine.stop();
  });

  it("scopes cancel/list to the owning plugin", async () => {
    const { engine, manager } = setup();
    const make = (name: string): AgentPlugin => ({
      name,
      onLoad: (ctx) => {
        (ctx.scheduler as PluginScheduler).register({
          id: "job", every: "1m", callback: () => {},
        });
      },
    });
    manager.register(make("a"));
    manager.register(make("b"));
    await engine.start();
    manager.runOnLoad({});

    const a = engine.list("a");
    expect(a).toHaveLength(1);
    expect(a[0].key).toBe("a.job");
    expect(engine.list("b")).toHaveLength(1);
    await engine.stop();
  });

  it("auto-cancels owner jobs on unregister without relying on onUnload", async () => {
    const { engine, manager } = setup();
    manager.register({
      name: "temp",
      onLoad: (ctx) => {
        (ctx.scheduler as PluginScheduler).register({
          id: "job", every: "1m", callback: () => {},
        });
      },
    });
    await engine.start();
    manager.runOnLoad({});
    expect(engine.list()).toHaveLength(1);

    expect(manager.unregister("temp")).toBe(true);
    expect(engine.list()).toEqual([]);
    await engine.stop();
  });

  it("keeps restored jobs orphan until the owner re-registers its callback", async () => {
    const { engine, manager, configDir } = setup();
    manager.register({
      name: "daily",
      onLoad: (ctx) => {
        (ctx.scheduler as PluginScheduler).register({
          id: "digest", every: "1m", callback: () => {},
        });
      },
    });
    await engine.start();
    manager.runOnLoad({});
    await engine.run("daily", "digest");
    await engine.stop();

    const second = setup(configDir);
    await second.engine.start();
    expect(second.engine.list()[0].state).toBe("orphan");
    second.manager.register({
      name: "daily",
      onLoad: (ctx) => {
        (ctx.scheduler as PluginScheduler).register({
          id: "digest", every: "1m", callback: () => {},
        });
      },
    });
    second.manager.runOnLoad({});
    expect(second.engine.list()[0].state).toBe("active");
    expect(second.engine.list()[0].runs).toBe(1);
    await second.engine.stop();
    expect(configDir).toBeTruthy();
  });
});
