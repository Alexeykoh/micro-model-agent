// Хранилище jobs-файла планировщика: валидация, fail-closed, атомарная запись.
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cronIntervalMs,
  parseEvery,
  readSchedulerFile,
  removeJob,
  schedulerFilePath,
  upsertJob,
  validateJobRecord,
  writeSchedulerFile,
} from "../src/modules/plugins/scheduler/store";
import { SCHEDULER_FILE_VERSION, type SchedulerJobRecord, type SchedulerLimits } from "../src/modules/plugins/scheduler/types";

const limits: SchedulerLimits = { maxJobs: 3, minIntervalMs: 1000 };

function dir(): string {
  return mkdtempSync(join(tmpdir(), "mma-sched-"));
}

function record(patch: Partial<SchedulerJobRecord> = {}): SchedulerJobRecord {
  return {
    key: "daily.digest",
    plugin: "daily",
    schedule: { cron: "0 9 * * *", timezone: "UTC" },
    enabled: true,
    overlap: "skip",
    timeoutMs: 60_000,
    runs: 0,
    errors: 0,
    ...patch,
  };
}

describe("parseEvery", () => {
  it("parses duration suffixes", () => {
    expect(parseEvery("500ms", 1000)).toBeNull();
    expect(parseEvery("1s", 1000)).toBe(1000);
    expect(parseEvery("5m", 1000)).toBe(300_000);
    expect(parseEvery("1h", 1000)).toBe(3_600_000);
    expect(parseEvery(2000, 1000)).toBe(2000);
  });

  it("rejects malformed and sub-threshold values", () => {
    expect(parseEvery("5", 1000)).toBeNull();
    expect(parseEvery("5d", 1000)).toBeNull();
    expect(parseEvery("0m", 1000)).toBeNull();
    expect(parseEvery(999, 1000)).toBeNull();
  });
});

describe("cronIntervalMs", () => {
  it("distinguishes second-level and minute-level patterns", () => {
    expect(cronIntervalMs("0 9 * * *")).toBe(60_000);
    expect(cronIntervalMs("* * * * * *")).toBe(1000);
    expect(cronIntervalMs("*/5 * * * * *")).toBe(5000);
    expect(cronIntervalMs("0 9 * * * *")).toBe(60_000);
  });

  it("rejects wrong field counts", () => {
    expect(cronIntervalMs("* * * *")).toBeNull();
    expect(cronIntervalMs("* * * * * * *")).toBeNull();
  });
});

describe("validateJobRecord", () => {
  it("accepts a valid record and fills defaults", () => {
    const v = validateJobRecord(record(), limits);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.record.overlap).toBe("skip");
      expect(v.record.timeoutMs).toBe(60_000);
      expect(v.record.enabled).toBe(true);
    }
  });

  it("rejects bad keys, owner mismatch and ambiguous schedules", () => {
    expect(validateJobRecord(record({ key: "Bad.key" }), limits).ok).toBe(false);
    expect(validateJobRecord(record({ key: "other.digest" }), limits).ok).toBe(false);
    expect(validateJobRecord(record({ schedule: { every: "5m", cron: "0 9 * * *", timezone: "UTC" } }), limits).ok).toBe(false);
    expect(validateJobRecord(record({ schedule: { timezone: "UTC" } }), limits).ok).toBe(false);
  });

  it("rejects sub-threshold schedules and bad overlap/timeout", () => {
    expect(validateJobRecord(record({ schedule: { every: "500ms", timezone: "UTC" } }), limits).ok).toBe(false);
    expect(validateJobRecord(record({ schedule: { cron: "* * * * * *", timezone: "UTC" } }), { ...limits, minIntervalMs: 2000 }).ok).toBe(false);
    expect(validateJobRecord(record({ overlap: "allow!" as "skip" }), limits).ok).toBe(false);
    expect(validateJobRecord(record({ timeoutMs: 400_000 }), limits).ok).toBe(false);
  });
});

describe("readSchedulerFile", () => {
  it("returns empty file when absent", () => {
    const r = readSchedulerFile(schedulerFilePath(dir()), limits);
    expect(r.file.jobs).toEqual([]);
    expect(r.error).toBeUndefined();
  });

  it("roundtrips a valid file", () => {
    const path = schedulerFilePath(dir());
    writeSchedulerFile(path, { version: SCHEDULER_FILE_VERSION, jobs: [record()] });
    const r = readSchedulerFile(path, limits);
    expect(r.error).toBeUndefined();
    expect(r.file.jobs[0].key).toBe("daily.digest");
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it("fails closed on broken JSON, unknown version, too many jobs and duplicates", () => {
    const d = dir();
    const path = schedulerFilePath(d);
    writeFileSync(path, "{broken", "utf8");
    expect(readSchedulerFile(path, limits).file.jobs).toEqual([]);
    expect(readSchedulerFile(path, limits).error).toContain("unreadable");

    writeFileSync(path, JSON.stringify({ version: 99, jobs: [] }), "utf8");
    expect(readSchedulerFile(path, limits).error).toContain("unsupported");

    writeFileSync(path, JSON.stringify({ version: 1, jobs: [record(), record({ key: "daily.other" }), record({ key: "daily.third" }), record({ key: "daily.fourth" })] }), "utf8");
    expect(readSchedulerFile(path, limits).error).toBe("too many jobs");

    writeFileSync(path, JSON.stringify({ version: 1, jobs: [record(), record()] }), "utf8");
    expect(readSchedulerFile(path, limits).error).toContain("duplicate");
  });
});

describe("upsertJob / removeJob", () => {
  it("inserts, updates in place and enforces maxJobs", () => {
    const path = schedulerFilePath(dir());
    expect(upsertJob(path, record(), limits).ok).toBe(true);
    expect(upsertJob(path, record({ runs: 5 }), limits).ok).toBe(true);
    let jobs = readSchedulerFile(path, limits).file.jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].runs).toBe(5);

    expect(upsertJob(path, record({ key: "daily.b" }), limits).ok).toBe(true);
    expect(upsertJob(path, record({ key: "daily.c" }), limits).ok).toBe(true);
    expect(upsertJob(path, record({ key: "daily.d" }), limits).ok).toBe(false);
    jobs = readSchedulerFile(path, limits).file.jobs;
    expect(jobs).toHaveLength(3);
  });

  it("removes only the matching key", () => {
    const path = schedulerFilePath(dir());
    upsertJob(path, record(), limits);
    upsertJob(path, record({ key: "daily.b" }), limits);
    removeJob(path, "daily.b");
    expect(readSchedulerFile(path, limits).file.jobs.map((j) => j.key)).toEqual(["daily.digest"]);
  });

  it("writes parseable JSON with a trailing newline", () => {
    const path = schedulerFilePath(dir());
    writeSchedulerFile(path, { version: SCHEDULER_FILE_VERSION, jobs: [] });
    expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
  });
});
