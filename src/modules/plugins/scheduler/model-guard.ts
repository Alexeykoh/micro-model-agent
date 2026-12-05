// Guard-прокси hostBridge для заданий по расписанию: лимиты и явная сессия.
// Это guardrail для честного плагина, не enforcement: плагин — in-process код.
import type { HostBridge, HostBridgeSubmitOptions } from "../../types";
import type { SchedulerLog } from "./types";

export interface ModelGuardOptions {
  hostBridge: HostBridge | undefined;
  key: string;
  sessionId?: string;
  maxPerRun: number;
  maxPerHour: number;
  log: SchedulerLog;
  now?: () => number;
}

export function guardHostBridge(opts: ModelGuardOptions): HostBridge | undefined {
  const bridge = opts.hostBridge;
  if (!bridge) return undefined;
  const now = opts.now ?? (() => Date.now());
  let perRun = 0;
  const perHour = new Map<number, number>();

  const submit = async (text: string, o?: HostBridgeSubmitOptions): Promise<unknown> => {
    if (!opts.sessionId) {
      throw new Error("scheduled job calling the model requires an explicit sessionId");
    }
    perRun += 1;
    if (perRun > opts.maxPerRun) {
      throw new Error(`scheduled job model call limit per run exceeded (${opts.maxPerRun})`);
    }
    const hour = Math.floor(now() / 3_600_000);
    const used = (perHour.get(hour) ?? 0) + 1;
    perHour.set(hour, used);
    if (used > opts.maxPerHour) {
      throw new Error(`scheduled job model call limit per hour exceeded (${opts.maxPerHour})`);
    }
    opts.log.diagnostic("info", "scheduler_turn_started", { key: opts.key, sessionId: opts.sessionId });
    try {
      return await bridge.submit(text, { ...o, sessionId: opts.sessionId });
    } finally {
      opts.log.diagnostic("info", "scheduler_turn_finished", { key: opts.key });
    }
  };

  return {
    isBusy: () => bridge.isBusy(),
    submit,
    interrupt: () => bridge.interrupt(),
    ...(bridge.subscribeOutput ? { subscribeOutput: (fn) => bridge.subscribeOutput!(fn) } : {}),
  };
}
