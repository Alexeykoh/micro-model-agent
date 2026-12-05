/**
 * Контракт хранилища заданий планировщика плагинов.
 * В файле живут только данные: callback, параметры и секреты не сериализуются.
 */
export const SCHEDULER_FILE_VERSION = 1;
export const JOB_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_TIMEOUT_MS = 300_000;

export interface SchedulerSchedule {
  /** `/^\d+(ms|s|m|h)$/` или число миллисекунд. Ровно одно из every / cron. */
  every?: string | number;
  /** Cron 5 или 6 полей. */
  cron?: string;
  /** IANA-таймзона; по умолчанию UTC. */
  timezone: string;
}

export interface SchedulerJobRecord {
  /** `<plugin>.<id>` — обе части валидируются по JOB_ID_RE. */
  key: string;
  plugin: string;
  schedule: SchedulerSchedule;
  enabled: boolean;
  overlap: "skip" | "allow";
  timeoutMs: number;
  sessionId?: string;
  lastRunAt?: string;
  runs: number;
  errors: number;
}

export interface SchedulerFile {
  version: number;
  jobs: SchedulerJobRecord[];
}

export interface SchedulerLimits {
  maxJobs: number;
  minIntervalMs: number;
  lockStaleMs?: number;
}

export interface SchedulerReadResult {
  file: SchedulerFile;
  /** Причина fail-closed; задания при ошибке не возвращаются. */
  error?: string;
}

export function emptySchedulerFile(): SchedulerFile {
  return { version: SCHEDULER_FILE_VERSION, jobs: [] };
}

export type JobState = "active" | "paused" | "orphan" | "in_flight" | "in_flight_turn";

export interface PluginJobInfo {
  id: string;
  key: string;
  plugin: string;
  schedule: SchedulerSchedule;
  enabled: boolean;
  state: JobState;
  lastRunAt?: string;
  nextRunAt?: string;
  runs: number;
  errors: number;
}

export interface SchedulerLog {
  diagnostic(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>): void;
}

export interface SchedulerTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export type JobCallback = (ctx: Record<string, unknown>) => void | Promise<void>;

/** Публичный контракт задания, который плагин отдаёт в `ctx.scheduler.register`. */
export interface PluginJobSpec {
  /** Локальный id, ^[a-z0-9][a-z0-9._-]{0,63}$; полный ключ — `<plugin>.<id>`. */
  id: string;
  /** Ровно одно из every / cron. */
  every?: string | number;
  cron?: string;
  /** IANA-таймзона, по умолчанию UTC. */
  timezone?: string;
  /** 'skip' (по умолчанию) — не запускать, пока предыдущий тик in-flight. */
  overlap?: "skip" | "allow";
  /** Таймаут callback, по умолчанию 60000, максимум 300000 мс. */
  timeoutMs?: number;
  /** Обязателен, если callback вызывает модель через hostBridge.submit(). */
  sessionId?: string;
  callback: JobCallback;
}

/** API планировщика в контексте плагина; методы скоупируются владельцем. */
export interface PluginScheduler {
  register(spec: PluginJobSpec): string;
  cancel(id: string): boolean;
  pause(id: string): boolean;
  resume(id: string): boolean;
  run(id: string): Promise<void>;
  list(): PluginJobInfo[];
}
