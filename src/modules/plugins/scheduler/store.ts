// Хранилище jobs-файла планировщика: валидация, fail-closed, атомарная запись.
// Путь выводится из configDir — пользовательские данные не участвуют в пути.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  emptySchedulerFile,
  JOB_ID_RE,
  MAX_TIMEOUT_MS,
  SCHEDULER_FILE_VERSION,
  type SchedulerFile,
  type SchedulerJobRecord,
  type SchedulerLimits,
  type SchedulerReadResult,
} from "./types";

export function schedulerFilePath(configDir: string): string {
  return join(configDir, "scheduler.json");
}

/** `5m` / `1h` / `30s` / `500ms` / число мс → миллисекунды; null — невалидно. */
export function parseEvery(value: string | number, minIntervalMs: number): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= minIntervalMs ? value : null;
  }
  const m = /^(\d+)(ms|s|m|h)$/.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const factor = m[2] === "ms" ? 1 : m[2] === "s" ? 1000 : m[2] === "m" ? 60_000 : 3_600_000;
  const ms = n * factor;
  return Number.isSafeInteger(ms) && ms >= minIntervalMs ? ms : null;
}

/** Оценка минимального интервала cron: 6-й поле-секунды или минутный минимум. */
export function cronIntervalMs(cron: string): number | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) return null;
  if (fields.length === 5) return 60_000;
  const sec = fields[0];
  if (sec === "*" || sec === "?") return 1000;
  const step = /^\*\/(\d+)$/.exec(sec);
  if (step) {
    const n = Number(step[1]);
    return n > 0 && n <= 59 ? n * 1000 : null;
  }
  return 60_000;
}

type Validation = { ok: true; record: SchedulerJobRecord } | { ok: false; reason: string };

export function validateJobRecord(raw: unknown, limits: SchedulerLimits): Validation {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "record is not an object" };
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== "string" || typeof r.plugin !== "string") {
    return { ok: false, reason: "key/plugin must be strings" };
  }
  const parts = r.key.split(".");
  if (parts.length !== 2 || !JOB_ID_RE.test(parts[0]) || !JOB_ID_RE.test(parts[1])) {
    return { ok: false, reason: "key must be <plugin>.<id>" };
  }
  if (parts[0] !== r.plugin) return { ok: false, reason: "key owner mismatch" };

  const s = r.schedule as Record<string, unknown> | undefined;
  if (!s || typeof s !== "object") return { ok: false, reason: "schedule is required" };
  const hasEvery = s.every !== undefined;
  const hasCron = s.cron !== undefined;
  if (hasEvery === hasCron) return { ok: false, reason: "exactly one of every/cron" };
  if (typeof s.timezone !== "string" || s.timezone.length === 0 || s.timezone.length > 64) {
    return { ok: false, reason: "timezone must be a non-empty string" };
  }
  if (hasEvery && parseEvery(s.every as string | number, limits.minIntervalMs) === null) {
    return { ok: false, reason: "every is invalid or below minIntervalMs" };
  }
  if (hasCron) {
    if (typeof s.cron !== "string") return { ok: false, reason: "cron must be a string" };
    const ms = cronIntervalMs(s.cron);
    if (ms === null || ms < limits.minIntervalMs) {
      return { ok: false, reason: "cron is invalid or below minIntervalMs" };
    }
  }

  if (r.enabled !== undefined && typeof r.enabled !== "boolean") {
    return { ok: false, reason: "enabled must be boolean" };
  }
  if (r.overlap !== undefined && r.overlap !== "skip" && r.overlap !== "allow") {
    return { ok: false, reason: "overlap must be skip|allow" };
  }
  if (r.timeoutMs !== undefined && (typeof r.timeoutMs !== "number" || r.timeoutMs < 1 || r.timeoutMs > MAX_TIMEOUT_MS)) {
    return { ok: false, reason: "timeoutMs out of range" };
  }
  if (r.sessionId !== undefined && (typeof r.sessionId !== "string" || r.sessionId.length > 128)) {
    return { ok: false, reason: "sessionId must be a short string" };
  }
  if (r.lastRunAt !== undefined && (typeof r.lastRunAt !== "string" || Number.isNaN(Date.parse(r.lastRunAt)))) {
    return { ok: false, reason: "lastRunAt must be an ISO date" };
  }
  for (const n of ["runs", "errors"] as const) {
    if (r[n] !== undefined && (typeof r[n] !== "number" || !Number.isInteger(r[n]) || (r[n] as number) < 0)) {
      return { ok: false, reason: `${n} must be a non-negative integer` };
    }
  }

  return {
    ok: true,
    record: {
      key: r.key,
      plugin: r.plugin,
      schedule: {
        ...(hasEvery ? { every: s.every as string | number } : {}),
        ...(hasCron ? { cron: s.cron as string } : {}),
        timezone: s.timezone as string,
      },
      enabled: (r.enabled as boolean | undefined) ?? true,
      overlap: (r.overlap as "skip" | "allow" | undefined) ?? "skip",
      timeoutMs: (r.timeoutMs as number | undefined) ?? 60_000,
      ...(r.sessionId !== undefined ? { sessionId: r.sessionId as string } : {}),
      ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt as string } : {}),
      runs: (r.runs as number | undefined) ?? 0,
      errors: (r.errors as number | undefined) ?? 0,
    },
  };
}

/** Битый/неизвестный файл → пустой файл + причина (fail-closed). */
export function readSchedulerFile(path: string, limits: SchedulerLimits): SchedulerReadResult {
  if (!existsSync(path)) return { file: emptySchedulerFile() };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { file: emptySchedulerFile(), error: `unreadable scheduler file: ${String(err)}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { file: emptySchedulerFile(), error: "scheduler file is not an object" };
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.version !== SCHEDULER_FILE_VERSION) {
    return { file: emptySchedulerFile(), error: `unsupported scheduler version: ${String(raw.version)}` };
  }
  if (!Array.isArray(raw.jobs)) {
    return { file: emptySchedulerFile(), error: "jobs must be an array" };
  }
  if (raw.jobs.length > limits.maxJobs) {
    return { file: emptySchedulerFile(), error: "too many jobs" };
  }
  const jobs: SchedulerJobRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw.jobs) {
    const v = validateJobRecord(item, limits);
    if (!v.ok) return { file: emptySchedulerFile(), error: v.reason };
    if (seen.has(v.record.key)) return { file: emptySchedulerFile(), error: `duplicate key ${v.record.key}` };
    seen.add(v.record.key);
    jobs.push(v.record);
  }
  return { file: { version: SCHEDULER_FILE_VERSION, jobs } };
}

/** Атомарная запись: tmp → rename (тот же приём, что в skills/usage.ts). */
export function writeSchedulerFile(path: string, file: SchedulerFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

export function upsertJob(
  path: string,
  record: SchedulerJobRecord,
  limits: SchedulerLimits,
): { ok: boolean; reason?: string } {
  const v = validateJobRecord(record, limits);
  if (!v.ok) return v;
  const { file } = readSchedulerFile(path, limits);
  const idx = file.jobs.findIndex((j) => j.key === v.record.key);
  if (idx >= 0) file.jobs[idx] = v.record;
  else {
    if (file.jobs.length >= limits.maxJobs) return { ok: false, reason: "maxJobs reached" };
    file.jobs.push(v.record);
  }
  writeSchedulerFile(path, file);
  return { ok: true };
}

export function removeJob(path: string, key: string): void {
  const { file } = readSchedulerFile(path, { maxJobs: Number.MAX_SAFE_INTEGER, minIntervalMs: 0 });
  const next = file.jobs.filter((j) => j.key !== key);
  if (next.length !== file.jobs.length) writeSchedulerFile(path, { version: SCHEDULER_FILE_VERSION, jobs: next });
}
