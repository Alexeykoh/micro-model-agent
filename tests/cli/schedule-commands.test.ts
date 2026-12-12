// CLI планировщика: список заданий и аварийная пауза.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProgram } from "../../src/cli/commands";
import { listScheduledJobs, pauseScheduledJob } from "../../src/cli/schedule-commands";
import { writeSchedulerFile } from "../../src/modules/plugins/scheduler/store";
import { SCHEDULER_FILE_VERSION, type SchedulerJobRecord } from "../../src/modules/plugins/scheduler/types";

function job(patch: Partial<SchedulerJobRecord> = {}): SchedulerJobRecord {
  return {
    key: "daily.digest", plugin: "daily",
    schedule: { cron: "0 9 * * *", timezone: "UTC" },
    enabled: true, overlap: "skip", timeoutMs: 60_000, runs: 3, errors: 0,
    ...patch,
  };
}

function dirWithJobs(jobs: SchedulerJobRecord[]): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-sched-cli-"));
  writeSchedulerFile(join(dir, "scheduler.json"), { version: SCHEDULER_FILE_VERSION, jobs });
  return dir;
}

describe("mma schedule CLI", () => {
  it("registers schedule with list and pause subcommands", async () => {
    const program = await createProgram();
    const schedule = program.commands.find((c) => c.name() === "schedule");
    expect(schedule).toBeDefined();
    expect(schedule!.commands.map((c) => c.name())).toEqual(["list", "pause"]);
  });

  it("lists jobs from the config dir", () => {
    const dir = dirWithJobs([job(), job({ key: "other.tick", plugin: "other", schedule: { every: "5m", timezone: "UTC" } })]);
    const { file, error } = listScheduledJobs(dir);
    expect(error).toBeUndefined();
    expect(file.jobs.map((j) => j.key)).toEqual(["daily.digest", "other.tick"]);
  });

  it("reports an empty schedule", () => {
    expect(listScheduledJobs(mkdtempSync(join(tmpdir(), "mma-sched-cli-"))).file.jobs).toEqual([]);
  });

  it("pauses a job and keeps the rest intact", () => {
    const dir = dirWithJobs([job(), job({ key: "other.tick", plugin: "other" })]);
    expect(pauseScheduledJob(dir, "daily.digest")).toBe(true);
    const jobs = listScheduledJobs(dir).file.jobs;
    expect(jobs.find((j) => j.key === "daily.digest")?.enabled).toBe(false);
    expect(jobs.find((j) => j.key === "other.tick")?.enabled).toBe(true);
  });

  it("returns false for an unknown key without touching the file", () => {
    const dir = dirWithJobs([job()]);
    expect(pauseScheduledJob(dir, "nope.job")).toBe(false);
    expect(listScheduledJobs(dir).file.jobs[0].enabled).toBe(true);
  });
});
