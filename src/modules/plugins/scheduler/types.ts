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
}

export interface SchedulerReadResult {
  file: SchedulerFile;
  /** Причина fail-closed; задания при ошибке не возвращаются. */
  error?: string;
}

export function emptySchedulerFile(): SchedulerFile {
  return { version: SCHEDULER_FILE_VERSION, jobs: [] };
}
