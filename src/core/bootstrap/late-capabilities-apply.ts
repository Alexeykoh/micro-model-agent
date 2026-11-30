/**
 * Поздний резолв возможностей модели после сборки агента (GC9TGK, финал ревью).
 *
 * Старт не ждёт capabilities-пробы: как только она приземлилась, применяем
 * живой verdict через публичный `agent.reconfigure({ probe: false })`.
 * `phaseReconfigure` публикует caps в `AgentDeps` и пересобирает провайдера,
 * поэтому CLI/one-shot и первая web-сессия видят тот же резолв, что и UI (INV-R8).
 */
import type { AppConfig } from "../../config/types";
import type { Logger } from "../../logger/app-logger";

/** Узкий публичный контракт агента, достаточный для позднего применения. */
export interface LateCapabilitiesAgent {
  readonly currentIteration: number;
  reconfigure(config: AppConfig, opts?: { probe?: boolean }): Promise<void>;
}

export function applyLateCapabilities(opts: {
  agent: LateCapabilitiesAgent;
  config: AppConfig;
  resolved: Promise<unknown>;
  logger?: Pick<Logger, "logSilent">;
}): void {
  void (async () => {
    const note = (message: string): void => opts.logger?.logSilent("warn", message);
    try {
      await opts.resolved;
    } catch (e) {
      note(`late capabilities probe failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    // Ход уже начался — не меняем бюджет/провайдера под ногами у петли.
    if (opts.agent.currentIteration > 0) return;
    try {
      await opts.agent.reconfigure(opts.config, { probe: false });
    } catch (e) {
      note(`late capabilities reconfigure failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  })();
}
