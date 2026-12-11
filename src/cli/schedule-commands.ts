// CLI планировщика: list / pause — аварийный выключатель заданий плагинов.
import type { Command } from "commander";
import { t } from "../i18n/index";
import { getDefaultChannel } from "../output";
import { globalMmaDir } from "../config/paths";
import {
  readSchedulerFile,
  schedulerFilePath,
  writeSchedulerFile,
} from "../modules/plugins/scheduler/store";
import { SCHEDULER_FILE_VERSION } from "../modules/plugins/scheduler/types";
import { fail } from "./exit-code";

/** Читаем без лимитов: команда только показывает и ставит на паузу существующие задания. */
const readLimits = { maxJobs: Number.MAX_SAFE_INTEGER, minIntervalMs: 0 };

/** Чистые операции над jobs-файлом — тестируются без CLI и bootstrap. */
export function listScheduledJobs(configDir: string) {
  return readSchedulerFile(schedulerFilePath(configDir), readLimits);
}

export function pauseScheduledJob(configDir: string, key: string): boolean {
  const path = schedulerFilePath(configDir);
  const { file } = readSchedulerFile(path, readLimits);
  const job = file.jobs.find((j) => j.key === key);
  if (!job) return false;
  job.enabled = false;
  writeSchedulerFile(path, { version: SCHEDULER_FILE_VERSION, jobs: file.jobs });
  return true;
}

export function buildScheduleCommands(program: Command): void {
  const schedule = program.command("schedule").description(t("cli.schedule_description"));

  schedule
    .command("list")
    .description(t("cli.schedule_list_description"))
    .action(() => {
      const { file, error } = listScheduledJobs(globalMmaDir());
      if (error) getDefaultChannel().writeLine(error, "stderr");
      if (file.jobs.length === 0) {
        getDefaultChannel().writeLine(t("cli.schedule_empty"));
        return;
      }
      for (const job of file.jobs) {
        const when = job.schedule.cron ?? job.schedule.every ?? "-";
        const state = job.enabled ? "on" : "off";
        getDefaultChannel().writeLine(
          `${job.key}  ${when}  ${job.schedule.timezone}  ${state}  runs=${job.runs} errors=${job.errors}`,
        );
      }
    });

  schedule
    .command("pause")
    .argument("<key>", t("cli.schedule_job_key"))
    .description(t("cli.schedule_pause_description"))
    .action((key: string) => {
      if (!pauseScheduledJob(globalMmaDir(), key)) {
        fail(t("cli.schedule_not_found", { key }));
        return;
      }
      getDefaultChannel().writeLine(t("cli.schedule_paused", { key }));
    });
}
