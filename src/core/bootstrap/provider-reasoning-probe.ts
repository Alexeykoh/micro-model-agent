/**
 * Стартовая reasoning-проба (B2, вынесено из provider-phase по правилу 6).
 * Фоновая: агент потребляет её лениво перед первым LLM-вызовом, поэтому
 * Startup не ждёт лишний round-trip.
 */
import { t } from "../../i18n/index";
import type { AppConfig, ReasoningStrategy } from "../../config/types";
import type { LLMProvider } from "../../llm/provider";
import type { ProviderProbesBox } from "../agent/deps";
import type { DiscoveredCapabilities } from "../agent/provider-probes";
import type { Logger } from "../../logger/app-logger";
import { reasoningStrategyForProvider } from "../../modules/providers/manager";
import { rememberReasoningMechanism } from "../../modules/reasoning/probe";

/**
 * Планирует пробу и публикует её в живом боксе (INV-R2): main-агент и раннеры
 * читают одно значение, свитч переключает его на новую пару.
 *
 * GC9TGK: capabilities-проба идёт в фоне, поэтому стратегию/off/уровни берём
 * ТОЛЬКО после её резолва. Иначе холодный кэш дал бы `reasoningOff: false`
 * и ошибочный verdict кэшировался бы на 24 ч под ключом `…|nooff`.
 */
export function scheduleStartupReasoningProbe(opts: {
  config: AppConfig;
  llmProvider: LLMProvider;
  capabilitiesRef: ProviderProbesBox;
  probeBaseUrl: string;
  logger: Logger;
  capabilitiesPromise: Promise<DiscoveredCapabilities>;
}): Promise<boolean> {
  const { config, llmProvider, capabilitiesRef, probeBaseUrl, logger } = opts;
  const promise = (async (): Promise<boolean> => {
    // Ждём сетевую discovery, но не валим старт при её отказе (INV-15).
    const native = await opts.capabilitiesPromise.then(
      (probe) => probe,
      () => ({ reachable: false }),
    );
    void native;
    const modelOverride = config.modelCapabilities?.[config.model];
    const strategy: ReasoningStrategy = reasoningStrategyForProvider(
      config.provider,
      capabilitiesRef.probe,
      modelOverride,
    );
    const reasoningOff = capabilitiesRef.probe?.reasoningOff ?? modelOverride?.reasoningOff === true;
    const levels = capabilitiesRef.probe?.reasoningLevels ?? modelOverride?.reasoningLevels;

    // Публикуем резолв во все живые точки (INV-R8): UI и queries видят одно.
    rememberReasoningMechanism(probeBaseUrl, config.model, { strategy, reasoningOff, levels });
    capabilitiesRef.reasoningStrategy = strategy;
    capabilitiesRef.reasoningLevels = levels;
    capabilitiesRef.reasoningOff = reasoningOff;

    if (
      !config.model.trim() ||
      !config.reasoning ||
      config.reasoning.mode === "none" ||
      strategy === "none"
    ) {
      return false;
    }
    try {
      const { probeReasoningSupportCached } = await import("../../modules/reasoning/probe");
      const passed = await probeReasoningSupportCached(
        llmProvider,
        strategy,
        reasoningOff,
        probeBaseUrl,
        config.model,
        levels,
      );
      logger.logSilent(
        "info",
        t("env.reasoning_probe", {
          strategy,
          result: passed === true ? t("env.reasoning_respected") : t("env.reasoning_ignored"),
        }),
      );
      // null (транзиентка) — фолбэк «не пройдено» на эту сессию.
      return passed === true;
    } catch (e) {
      // INV-15: «не смогли проверить» ≠ «не поддерживается».
      logger.logSilent(
        "warn",
        t("env.reasoning_probe_failed", {
          strategy,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
      return false;
    }
  })();
  capabilitiesRef.reasoningProbe = () => promise;
  return promise;
}
