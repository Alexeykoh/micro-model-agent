// Публичный API планировщика для плагина: методы скоупируются владельцем.
import type { HostBridge } from "../../types";
import { guardHostBridge } from "./model-guard";
import type { SchedulerEngine } from "./scheduler";
import type { PluginJobSpec, PluginScheduler, SchedulerLog } from "./types";

export interface PluginSchedulerOptions {
  engine: SchedulerEngine;
  plugin: string;
  maxModelCallsPerRun: number;
  maxModelCallsPerHour: number;
  log: SchedulerLog;
  /** Мост хота читается в момент тика — на onLoad он ещё не зарегистрирован. */
  hostBridgeProvider?: () => HostBridge | undefined;
}

export function createPluginScheduler(opts: PluginSchedulerOptions): PluginScheduler {
  const { engine, plugin } = opts;
  return {
    register: (spec: PluginJobSpec): string =>
      engine.register({
        plugin,
        id: spec.id,
        schedule: {
          ...(spec.every !== undefined ? { every: spec.every } : {}),
          ...(spec.cron !== undefined ? { cron: spec.cron } : {}),
          timezone: spec.timezone ?? "UTC",
        },
        ...(spec.overlap !== undefined ? { overlap: spec.overlap } : {}),
        ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
        ...(spec.sessionId !== undefined ? { sessionId: spec.sessionId } : {}),
        callback: (ctx) => {
          const guarded = guardHostBridge({
            hostBridge: opts.hostBridgeProvider?.(),
            key: `${plugin}.${spec.id}`,
            ...(spec.sessionId !== undefined ? { sessionId: spec.sessionId } : {}),
            maxPerRun: opts.maxModelCallsPerRun,
            maxPerHour: opts.maxModelCallsPerHour,
            log: opts.log,
          });
          return spec.callback({ ...ctx, ...(guarded ? { hostBridge: guarded } : {}) });
        },
      }),
    cancel: (id) => engine.cancel(plugin, id),
    pause: (id) => engine.pause(plugin, id),
    resume: (id) => engine.resume(plugin, id),
    run: (id) => engine.run(plugin, id),
    list: () => engine.list(plugin),
  };
}
