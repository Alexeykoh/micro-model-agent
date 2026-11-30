/**
 * Стартовая reasoning-проба (B2, вынесено из provider-phase по правилу 6).
 * Фоновая: агент потребляет её лениво перед первым LLM-вызовом, поэтому
 * Startup не ждёт лишний round-trip.
 */
import { t } from "../../i18n/index";
import type { AppConfig, ReasoningStrategy } from "../../config/types";
import type { LLMProvider } from "../../llm/provider";
import type { ProviderProbesBox } from "../agent/deps";
import type { Logger } from "../../logger/app-logger";

/**
 * Планирует пробу и публикует её в живом боксе (INV-R2): main-агент и раннеры
 * читают одно значение, свитч переключает его на новую пару.
 */
export function scheduleStartupReasoningProbe(opts: {
  config: AppConfig;
  llmProvider: LLMProvider;
  capabilitiesRef: ProviderProbesBox;
  reasoningStrategy: ReasoningStrategy;
  probeBaseUrl: string;
  logger: Logger;
}): Promise<boolean> {
  const { config, llmProvider, capabilitiesRef, reasoningStrategy, probeBaseUrl, logger } = opts;
  let promise: Promise<boolean> = Promise.resolve(false);
  if (
    config.model.trim() &&
    config.reasoning &&
    config.reasoning.mode !== "none" &&
    reasoningStrategy !== "none"
  ) {
    promise = (async () => {
      try {
        const { probeReasoningSupportCached } = await import("../../modules/reasoning/probe");
        const passed = await probeReasoningSupportCached(
          llmProvider,
          reasoningStrategy,
          capabilitiesRef.probe?.reasoningOff === true,
          probeBaseUrl,
          config.model,
          capabilitiesRef.probe?.reasoningLevels,
        );
        logger.logSilent(
          "info",
          t("env.reasoning_probe", {
            strategy: reasoningStrategy,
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
            strategy: reasoningStrategy,
            error: e instanceof Error ? e.message : String(e),
          }),
        );
        return false;
      }
    })();
  }
  capabilitiesRef.reasoningProbe = () => promise;
  return promise;
}
