// Жизненный цикл планировщика как модуля харнесса (INV-5/7/8).
import type { ModuleDef } from "../../../core/module-host";
import { SchedulerEngine } from "./scheduler";
import type { SchedulerLimits, SchedulerLog } from "./types";

export interface SchedulerModuleOptions {
  configDir: string;
  limits: SchedulerLimits;
  log: SchedulerLog;
  /** one-shot: задания не тикают, но хранилище доступно. */
  oneShot?: boolean;
}

export interface SchedulerModule {
  engine: SchedulerEngine;
  def: ModuleDef;
}

export const SCHEDULER_MODULE_META = { name: "plugin-scheduler", critical: false } as const;

export function createSchedulerModule(opts: SchedulerModuleOptions): SchedulerModule {
  const engine = new SchedulerEngine({
    configDir: opts.configDir,
    limits: opts.limits,
    log: opts.log,
  });
  const def: ModuleDef = {
    ...SCHEDULER_MODULE_META,
    setup: async () => {
      opts.log.diagnostic("info", "scheduler module setup", { oneShot: opts.oneShot === true });
      if (!opts.oneShot) await engine.start();
      opts.log.diagnostic("info", "scheduler module ready", { owner: engine.isOwner });
    },
    teardown: async () => {
      await engine.stop();
    },
  };
  return { engine, def };
}
