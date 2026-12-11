// Планирование тиков: croner для cron, собственный guarded-таймер для every.
// unref не используется: владелец таймеров всегда снимает их в teardown.
import { Cron } from "croner";

export interface TickHandle {
  stop(): void;
}

export interface TickHooks {
  onTick(): void;
  onError(err: unknown): void;
}

/** Cron 5/6 полей с явной таймзоной и изоляцией ошибок callback. */
export function scheduleCron(pattern: string, timezone: string, hooks: TickHooks): TickHandle {
  const job = new Cron(
    pattern,
    {
      timezone,
      catch: (err: unknown) => hooks.onError(err),
      protect: true,
    },
    () => hooks.onTick(),
  );
  return { stop: () => job.stop() };
}

/** Простой интервал; минимальный порог проверяется в store.validateJobRecord. */
export function scheduleEvery(ms: number, hooks: TickHooks): TickHandle {
  const timer = setInterval(() => {
    try {
      hooks.onTick();
    } catch (err) {
      hooks.onError(err);
    }
  }, ms);
  return { stop: () => clearInterval(timer) };
}

/** Следующий тик строго после `after` — пропущенные тики не проигрываются. */
export function nextRunAfter(pattern: string, timezone: string, after: Date): Date | null {
  const probe = new Cron(pattern, { timezone, paused: true });
  try {
    return probe.nextRun(after) ?? null;
  } finally {
    probe.stop();
  }
}
