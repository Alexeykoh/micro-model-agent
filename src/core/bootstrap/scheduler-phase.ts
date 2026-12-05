// Фаза планировщика: сборка модуля из живого конфига и one-shot-флага.
import { createSchedulerModule } from "../../modules/plugins/scheduler/module";
import { isOneShotMode, type ModulesPhaseInput } from "./state";

export function createSchedulerFor(input: ModulesPhaseInput) {
  return createSchedulerModule({
    configDir: input.dir,
    limits: {
      maxJobs: input.config.plugins?.scheduler?.maxJobs ?? 50,
      minIntervalMs: input.config.plugins?.scheduler?.minIntervalMs ?? 1000,
      lockStaleMs: input.config.plugins?.scheduler?.lockStaleMs ?? 10_000,
    },
    log: { diagnostic: (level, msg, meta) => input.logger.diagnostic(level, msg, meta) },
    oneShot: isOneShotMode(),
  });
}
