// Движок планировщика: реестр заданий, тики, overlap, timeout, изоляция ошибок.
import { nextRunAfter, scheduleCron, scheduleEvery, type TickHandle } from "./cron";
import { acquireSchedulerLock, isSchedulerLocked, type SchedulerLock } from "./lock";
import { parseEvery, readSchedulerFile, removeJob, schedulerFilePath, upsertJob } from "./store";
import {
  type JobCallback,
  type JobState,
  type PluginJobInfo,
  type SchedulerJobRecord,
  type SchedulerLimits,
  type SchedulerLog,
  type SchedulerTimers,
} from "./types";

export interface RegisterInput {
  plugin: string;
  id: string;
  schedule: { every?: string | number; cron?: string; timezone?: string };
  overlap?: "skip" | "allow";
  timeoutMs?: number;
  sessionId?: string;
  callback: JobCallback;
}

export interface SchedulerEngineOptions {
  configDir: string;
  limits: SchedulerLimits;
  log: SchedulerLog;
  now?: () => Date;
  timers?: SchedulerTimers;
  /** Тестовый шов: подмена пути jobs-файла. */
  jobsFile?: string;
  /** Тестовый шов: принудительный владелец лока. */
  forceOwner?: boolean;
}

const defaultTimers: SchedulerTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export class SchedulerEngine {
  private readonly file: string;
  private readonly timers: SchedulerTimers;
  private readonly now: () => Date;
  private readonly records = new Map<string, SchedulerJobRecord>();
  private readonly callbacks = new Map<string, JobCallback>();
  private readonly handles = new Map<string, TickHandle>();
  private readonly inFlight = new Set<string>();
  private lock: SchedulerLock | null = null;
  private standby: unknown = null;
  private held = false;
  private stopped = true;

  constructor(private readonly opts: SchedulerEngineOptions) {
    this.file = opts.jobsFile ?? schedulerFilePath(opts.configDir);
    this.timers = opts.timers ?? defaultTimers;
    this.now = opts.now ?? (() => new Date());
  }

  get isOwner(): boolean {
    return this.held;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    const { file, error } = readSchedulerFile(this.file, this.opts.limits);
    if (error) this.opts.log.diagnostic("warn", "scheduler jobs file failed closed", { reason: error });
    for (const job of file.jobs) this.records.set(job.key, job);

    if (this.opts.forceOwner) {
      this.held = true;
      this.armAll();
      return;
    }
    await this.tryAcquire();
    if (!this.held) {
      this.standby = this.timers.setInterval(() => void this.tryAcquire(), 5000);
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.standby !== null) this.timers.clearInterval(this.standby);
    this.standby = null;
    for (const handle of this.handles.values()) handle.stop();
    this.handles.clear();
    const lock = this.lock;
    this.lock = null;
    this.held = false;
    if (lock) await lock.release().catch((err: unknown) => this.opts.log.diagnostic("warn", "scheduler lock release failed", { reason: String(err) }));
  }

  register(input: RegisterInput): string {
    const key = `${input.plugin}.${input.id}`;
    const timezone = input.schedule.timezone ?? "UTC";
    const record: SchedulerJobRecord = {
      key,
      plugin: input.plugin,
      schedule: { ...input.schedule, timezone },
      enabled: true,
      overlap: input.overlap ?? "skip",
      timeoutMs: input.timeoutMs ?? 60_000,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      runs: 0,
      errors: 0,
    };
    const previous = this.records.get(key);
    if (previous) {
      record.runs = previous.runs;
      record.errors = previous.errors;
      record.lastRunAt = previous.lastRunAt;
      record.enabled = previous.enabled;
    }
    const res = upsertJob(this.file, record, this.opts.limits);
    if (!res.ok) {
      this.opts.log.diagnostic("warn", "scheduler job rejected", { key, reason: res.reason });
      return key;
    }
    this.records.set(key, record);
    this.callbacks.set(key, input.callback);
    if (this.held && record.enabled) this.arm(key);
    return key;
  }

  cancel(plugin: string, id: string): boolean {
    const key = `${plugin}.${id}`;
    if (!this.records.has(key)) return false;
    this.disarm(key);
    this.records.delete(key);
    this.callbacks.delete(key);
    removeJob(this.file, key);
    return true;
  }

  pause(plugin: string, id: string): boolean {
    return this.setEnabled(plugin, id, false);
  }

  resume(plugin: string, id: string): boolean {
    return this.setEnabled(plugin, id, true);
  }

  list(plugin?: string): PluginJobInfo[] {
    return [...this.records.values()]
      .filter((r) => plugin === undefined || r.plugin === plugin)
      .map((r) => ({
        id: r.key.slice(r.plugin.length + 1),
        key: r.key,
        plugin: r.plugin,
        schedule: r.schedule,
        enabled: r.enabled,
        state: this.stateOf(r),
        ...(r.lastRunAt ? { lastRunAt: r.lastRunAt } : {}),
        ...(this.nextRun(r) ? { nextRunAt: this.nextRun(r)!.toISOString() } : {}),
        runs: r.runs,
        errors: r.errors,
      }));
  }

  onUnload(plugin: string): void {
    for (const key of [...this.records.keys()]) {
      if (key.startsWith(`${plugin}.`)) this.cancel(plugin, key.slice(plugin.length + 1));
    }
  }

  async run(plugin: string, id: string): Promise<void> {
    const key = `${plugin}.${id}`;
    const record = this.records.get(key);
    if (!record) return;
    await this.tick(key, record);
  }

  private setEnabled(plugin: string, id: string, enabled: boolean): boolean {
    const key = `${plugin}.${id}`;
    const record = this.records.get(key);
    if (!record) return false;
    record.enabled = enabled;
    upsertJob(this.file, record, this.opts.limits);
    if (enabled && this.held) this.arm(key);
    else this.disarm(key);
    return true;
  }

  private stateOf(r: SchedulerJobRecord): JobState {
    if (!this.callbacks.has(r.key)) return "orphan";
    if (this.inFlight.has(r.key)) return "in_flight";
    return r.enabled ? "active" : "paused";
  }

  private nextRun(r: SchedulerJobRecord): Date | null {
    if (!r.enabled) return null;
    if (r.schedule.cron) return nextRunAfter(r.schedule.cron, r.schedule.timezone, this.now());
    const ms = parseEvery(r.schedule.every as string | number, 0);
    return ms === null ? null : new Date(this.now().getTime() + ms);
  }

  private armAll(): void {
    for (const [key, record] of this.records) if (record.enabled && this.callbacks.has(key)) this.arm(key);
  }

  private arm(key: string): void {
    if (this.handles.has(key)) return;
    const record = this.records.get(key);
    if (!record) return;
    const hooks = {
      onTick: () => void this.tick(key, record),
      onError: (err: unknown) => this.opts.log.diagnostic("error", "scheduler tick failed", { key, reason: String(err) }),
    };
    this.handles.set(
      key,
      record.schedule.cron
        ? scheduleCron(record.schedule.cron, record.schedule.timezone, hooks)
        : scheduleEvery(parseEvery(record.schedule.every as string | number, 0) ?? 60_000, hooks),
    );
  }

  private disarm(key: string): void {
    this.handles.get(key)?.stop();
    this.handles.delete(key);
  }

  private async tryAcquire(): Promise<void> {
    if (this.held || this.stopped) return;
    const locked = await isSchedulerLocked(this.file, this.opts.limits.lockStaleMs ?? 10_000, this.opts.log);
    if (locked) return;
    const lock = await acquireSchedulerLock(this.file, {
      staleMs: this.opts.limits.lockStaleMs ?? 10_000,
      onCompromised: (err) => this.opts.log.diagnostic("warn", "scheduler lock compromised", { reason: err.message }),
      log: this.opts.log,
    });
    if (!lock || this.stopped) return;
    this.lock = lock;
    this.held = true;
    if (this.standby !== null) this.timers.clearInterval(this.standby);
    this.standby = null;
    this.armAll();
    this.opts.log.diagnostic("info", "scheduler lock acquired", {});
  }

  private async tick(key: string, record: SchedulerJobRecord): Promise<void> {
    const callback = this.callbacks.get(key);
    if (!callback || !record.enabled) return;
    if (this.inFlight.has(key) && record.overlap === "skip") return;
    this.inFlight.add(key);
    this.opts.log.diagnostic("info", "scheduler_tick_started", { key });
    let timer: unknown = null;
    try {
      const work = Promise.resolve(callback({ plugin: record.plugin, jobId: key, sessionId: record.sessionId }));
      const timeout = new Promise<never>((_, reject) => {
        timer = this.timers.setTimeout(() => reject(new Error("scheduler tick timeout")), record.timeoutMs);
      });
      await Promise.race([work, timeout]);
      record.runs += 1;
    } catch (err) {
      record.errors += 1;
      this.opts.log.diagnostic("error", "scheduler_tick_error", { key, reason: String(err) });
    } finally {
      if (timer !== null) this.timers.clearTimeout(timer);
      this.inFlight.delete(key);
      record.lastRunAt = this.now().toISOString();
      upsertJob(this.file, record, this.opts.limits);
      this.opts.log.diagnostic("info", "scheduler_tick_finished", { key });
    }
  }
}
