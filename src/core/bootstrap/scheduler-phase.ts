// Фаза планировщика: сборка модуля из живого конфига и one-shot-флага.
import { createSchedulerModule } from "../../modules/plugins/scheduler/module";
import { isSchedulerHostMode, type ModulesPhaseInput } from "./state";

function schedulerLog(input: ModulesPhaseInput) {
  return { diagnostic: (level: "info" | "warn" | "error", msg: string, meta?: Record<string, unknown>) =>
    input.logger.diagnostic(level, msg, meta) };
}

export function createSchedulerFor(input: ModulesPhaseInput) {
  return createSchedulerModule({
    configDir: input.dir,
    limits: {
      maxJobs: input.config.plugins?.scheduler?.maxJobs ?? 50,
      minIntervalMs: input.config.plugins?.scheduler?.minIntervalMs ?? 1000,
      lockStaleMs: input.config.plugins?.scheduler?.lockStaleMs ?? 10_000,
    },
    log: schedulerLog(input),
    oneShot: !isSchedulerHostMode(),
  });
}

/** Подключает `ctx.scheduler` к плагинам и вызывает `onLoad` один раз. */
export function attachSchedulerToPlugins(
  input: ModulesPhaseInput,
  engine: import("../../modules/plugins/scheduler/scheduler").SchedulerEngine,
): void {
  input.pluginManager.setScheduler(engine, {
    maxModelCallsPerRun: input.config.plugins?.scheduler?.maxModelCallsPerRun ?? 3,
    maxModelCallsPerHour: input.config.plugins?.scheduler?.maxModelCallsPerHour ?? 20,
    log: schedulerLog(input),
    hostBridgeProvider: () => input.pluginManager.getHostBridge() ?? undefined,
  });
  input.pluginManager.runOnLoad({ configDir: input.dir, logger: input.logger });
}
