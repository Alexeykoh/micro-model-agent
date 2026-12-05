// Межпроцессная блокировка планировщика: тикает только владелец лока.
// proper-lockfile использует mkdir + heartbeat mtime; PID в файле — информация.
import lockfile from "proper-lockfile";

export interface SchedulerLock {
  release(): Promise<void>;
}

export interface LockOptions {
  staleMs: number;
  onCompromised(err: Error): void;
}

/** null — лок уже занят другим процессом (этот уходит в standby). */
export async function acquireSchedulerLock(file: string, opts: LockOptions): Promise<SchedulerLock | null> {
  try {
    const release = await lockfile.lock(file, {
      stale: opts.staleMs,
      update: Math.floor(opts.staleMs / 2),
      retries: 0,
      realpath: false,
      onCompromised: opts.onCompromised,
    });
    return { release: () => Promise.resolve(release()) };
  } catch {
    return null;
  }
}

/** Проверка для standby: свободен ли лок (устаревший считается свободным). */
export async function isSchedulerLocked(file: string, staleMs: number): Promise<boolean> {
  try {
    return await lockfile.check(file, { stale: staleMs, realpath: false });
  } catch {
    return false;
  }
}
