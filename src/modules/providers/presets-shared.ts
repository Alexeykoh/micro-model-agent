// Общая фабрика OpenAI-совместимого провайдера для builtin-пресетов.
// src/modules/providers/presets-shared.ts
import { OpenAICompatProvider, type RetryConfig } from "../../llm/openai-compat";
import type { RateLimitConfig } from "../../config/types";
import type { ProviderOptions } from "./types";

/** Сборка OpenAI-совместимого провайдера (дефолт для большинства бэкендов). */
export function openaiCompat(opts: ProviderOptions) {
  const retry = (opts.retry ?? {
    maxRetries: 3,
    baseDelay: 1000,
    maxDelay: 30000,
  }) as RetryConfig;
  const rateLimits = opts.rateLimits as RateLimitConfig | undefined;
  return new OpenAICompatProvider({
    model: opts.model,
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
    contextWindow: opts.contextWindow,
    retry,
    rateLimits,
    maxCompletionTokens: opts.maxCompletionTokens,
    getSessionId: opts.getSessionId,
    cache: opts.capabilities?.cache,
    reasoningStrategy: opts.capabilities?.reasoningStrategy,
    reasoningOff: opts.capabilities?.reasoningOff,
    reasoningLevels: opts.capabilities?.reasoningLevels,
    reasoningField: opts.capabilities?.reasoningField,
    logger: opts.logger,
  });
}
