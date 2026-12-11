// Межпроцессная блокировка планировщика: тикает только владелец лока.
// proper-lockfile использует mkdir + heartbeat mtime; PID в файле — информация.
import lockfile from "proper-lockfile";
import { causeOf } from "../../../logger/diagnose";
import type { SchedulerLog } from "./types";

export interface SchedulerLock {
  release(): Promise<void>;
}

export interface LockOptions {
  staleMs: number;
  onCompromised(err: Error): void;
  /** Куда писать busy/error (INV-15): «занято» и «сломалось» — разные исходы. */
  log?: Pick<SchedulerLog, "diagnostic">;
}

/** Код ошибки proper-lockfile: `ELOCKED` — лок держит другой процесс. */
function lockCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function reportLockFailure(
  log: Pick<SchedulerLog, "diagnostic"> | undefined,
  err: unknown,
  operation: string,
): void {
  const code = lockCode(err);
  const busy = code === "ELOCKED";
  log?.diagnostic(busy ? "info" : "warn", busy ? "scheduler lock busy" : "scheduler lock error", {
    operation,
    reason: busy ? "busy" : "error",
    ...(code ? { code } : {}),
    cause: causeOf(err),
  });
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
  } catch (err: unknown) {
    // Не всякая ошибка лока означает «занято»: EACCES/ENOENT — поломка, её
    // нельзя молча трактовать как ожидаемый standby.
    reportLockFailure(opts.log, err, "scheduler.lock.acquire");
    return null;
  }
}

/** Проверка для standby: свободен ли лок (устаревший считается свободным). */
export async function isSchedulerLocked(
  file: string,
  staleMs: number,
  log?: Pick<SchedulerLog, "diagnostic">,
): Promise<boolean> {
  try {
    return await lockfile.check(file, { stale: staleMs, realpath: false });
  } catch (err: unknown) {
    reportLockFailure(log, err, "scheduler.lock.check");
    return false;
  }
}
