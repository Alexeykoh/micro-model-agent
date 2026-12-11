// Привязка планировщика к реестру плагинов (вынесено из manager.ts, правило 6).
import type { HostBridge } from "../../types";
import { createPluginScheduler } from "./api";
import type { SchedulerEngine } from "./scheduler";
import type { SchedulerLog } from "./types";

export type { SchedulerEngine };

export interface SchedulerBindingOptions {
  maxModelCallsPerRun: number;
  maxModelCallsPerHour: number;
  log: SchedulerLog;
  hostBridgeProvider?: () => HostBridge | undefined;
}

export function bindScheduler(
  setProvider: (provider: (name: string) => ReturnType<typeof createPluginScheduler> | undefined) => void,
  setUnloadHook: (fn: (name: string) => void) => void,
  engine: SchedulerEngine,
  opts: SchedulerBindingOptions,
): void {
  setProvider((name) => createPluginScheduler({ engine, plugin: name, ...opts }));
  setUnloadHook((name) => engine.onUnload(name));
}
