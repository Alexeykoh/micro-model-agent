/**
 * Стартовый reasoning-резолв (B2, вынесено из provider-phase по правилу 6).
 *
 * Декларация — авторитет (INV-R10): проба поддержки больше не гейтит агента,
 * поэтому резолв не делает сетевых запросов. Он только публикует стратегию,
 * выключатель, уровни и дефолт в живые точки (INV-R8).
 */
import type { AppConfig, ReasoningStrategy } from "../../config/types";
import type { LLMProvider } from "../../llm/provider";
import type { ProviderProbesBox } from "../agent/deps";
import type { DiscoveredCapabilities } from "../agent/provider-probes";
import type { Logger } from "../../logger/app-logger";
import { reasoningStrategyForProvider } from "../../modules/providers/manager";
import { rememberReasoningMechanism } from "../../modules/reasoning/probe";

/** Планирует резолв и публикует его в живом боксе (INV-R2/R8). */
export function scheduleStartupReasoningProbe(opts: {
  config: AppConfig;
  llmProvider: LLMProvider;
  capabilitiesRef: ProviderProbesBox;
  probeBaseUrl: string;
  logger: Logger;
  capabilitiesPromise: Promise<DiscoveredCapabilities>;
}): Promise<boolean> {
  const { config, capabilitiesRef, probeBaseUrl } = opts;
  const promise = (async (): Promise<boolean> => {
    // Ждём сетевую discovery, но не валим старт при её отказе (INV-15).
    await opts.capabilitiesPromise.then(
      (probe) => probe,
      () => ({ reachable: false }),
    );
    const modelOverride = config.modelCapabilities?.[config.model];
    const strategy: ReasoningStrategy = reasoningStrategyForProvider(
      config.provider,
      capabilitiesRef.probe,
      modelOverride,
    );
    const reasoningOff = capabilitiesRef.probe?.reasoningOff ?? modelOverride?.reasoningOff === true;
    const levels = capabilitiesRef.probe?.reasoningLevels ?? modelOverride?.reasoningLevels;
    const defaultLevel =
      capabilitiesRef.probe?.reasoningDefault ?? modelOverride?.reasoningDefault;

    // Публикуем резолв во все живые точки (INV-R8): UI и queries видят одно.
    rememberReasoningMechanism(probeBaseUrl, config.model, {
      strategy,
      reasoningOff,
      levels,
      defaultLevel,
    });
    capabilitiesRef.reasoningStrategy = strategy;
    capabilitiesRef.reasoningLevels = levels;
    capabilitiesRef.reasoningDefault = defaultLevel;
    capabilitiesRef.reasoningOff = reasoningOff;

    return (
      !!config.model.trim() &&
      !!config.reasoning &&
      config.reasoning.mode !== "none" &&
      strategy !== "none"
    );
  })();
  capabilitiesRef.reasoningProbe = () => promise;
  return promise;
}
