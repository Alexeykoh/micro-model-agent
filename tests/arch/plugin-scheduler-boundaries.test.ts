// Архитектурный гейт: у каждого задания планировщика обязан быть живой владелец.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchedulerEngine } from "../../src/modules/plugins/scheduler/scheduler";
import { writeSchedulerFile } from "../../src/modules/plugins/scheduler/store";
import { SCHEDULER_FILE_VERSION } from "../../src/modules/plugins/scheduler/types";

function engine(configDir: string): SchedulerEngine {
  return new SchedulerEngine({
    configDir,
    limits: { maxJobs: 10, minIntervalMs: 1000, lockStaleMs: 10_000 },
    log: { diagnostic: () => {} },
    forceOwner: true,
  });
}

describe("scheduler ownership invariant", () => {
  it("marks a restored job without a callback as orphan and never ticks it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-sched-arch-"));
    writeSchedulerFile(join(dir, "scheduler.json"), {
      version: SCHEDULER_FILE_VERSION,
      jobs: [{
        key: "gone.job", plugin: "gone",
        schedule: { every: "1m", timezone: "UTC" },
        enabled: true, overlap: "skip", timeoutMs: 60_000, runs: 0, errors: 0,
      }],
    });
    const e = engine(dir);
    await e.start();
    expect(e.list().map((j) => j.state)).toEqual(["orphan"]);
    await expect(e.run("gone", "job")).resolves.toBeUndefined();
    expect(e.list()[0].runs).toBe(0);
    await e.stop();
  });

  it("rejects a job whose key owner does not match the plugin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-sched-arch-"));
    const e = engine(dir);
    await e.start();
    const key = e.register({
      plugin: "owner", id: "job", schedule: { every: "1m" }, callback: () => {},
    });
    expect(key).toBe("owner.job");
    expect(e.list("other")).toEqual([]);
    await e.stop();
  });
});
