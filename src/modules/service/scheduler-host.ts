// HostBridge для заданий планировщика в `mma serve`: ход идёт через RunPool.
import type { OutputEvent } from "../../output/types";
import type { HostBridge, HostBridgeSubmitOptions } from "../types";

export interface SchedulerHostDeps {
  isBusy(): boolean;
  /** Ставит интерактивный ход в FIFO сессии; `ok:false` — очередь полна/нет сессии. */
  submitTurn(text: string, sessionId: string): { ok: boolean; jobId?: string };
  whenFinished(jobId: string): Promise<unknown>;
  interrupt(sessionId: string): boolean;
  subscribeOutput(fn: (ev: OutputEvent) => void): () => void;
}

export function createSchedulerHostBridge(deps: SchedulerHostDeps): HostBridge {
  let lastSessionId: string | null = null;
  return {
    isBusy: () => deps.isBusy(),
    async submit(text: string, o?: HostBridgeSubmitOptions): Promise<unknown> {
      const sessionId = o?.sessionId;
      if (!sessionId) throw new Error("scheduled model call requires an explicit sessionId");
      lastSessionId = sessionId;
      const dispatched = deps.submitTurn(text, sessionId);
      if (!dispatched.ok || !dispatched.jobId) {
        throw new Error("scheduled model call could not be dispatched");
      }
      return await deps.whenFinished(dispatched.jobId);
    },
    interrupt: () => {
      if (lastSessionId) deps.interrupt(lastSessionId);
    },
    subscribeOutput: (fn) => deps.subscribeOutput(fn),
  };
}
