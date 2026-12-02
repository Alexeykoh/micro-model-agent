// Builtin-пресеты провайдеров: capabilities, кеш-поведение, фабрики, base URL.
// src/modules/providers/presets.ts
import type { ProviderSpec } from "./types";
import { openaiCompat } from "./presets-shared";
import { LOCAL_PROVIDER_PRESETS } from "./presets-local";

const OPENAI_COMPAT: ProviderSpec = {
  type: "openai-compat",
  label: "OpenAI-compatible (LM Studio, Ollama, vLLM, etc.)",
  baseUrl: "",
  capabilities: {
    streaming: true,
    tools: true,
    vision: false,
    reasoningStrategy: "prompt-tag",
    listModels: true,
    requiresKey: false,
    auth: "bearer",
    // Локальные серверы (LM Studio, llama.cpp, vLLM) кешируют KV-префикс на
    // сервере и отдают его в usage-полях OpenAI-формы.
    cache: {
      mechanism: "local",
      report: "openai",
      sessionHeader: false,
      requestCachePrompt: false,
      requestPromptCacheKey: false,
      requestSessionId: false,
      requestCacheControl: false,
      requestStreamUsage: true,
    },
  },
  create: openaiCompat,
};

const OPENROUTER: ProviderSpec = {
  type: "openrouter",
  label: "OpenRouter (openrouter.ai)",
  baseUrl: "https://openrouter.ai/api/v1",
  capabilities: {
    streaming: true,
    tools: true,
    vision: true,
    reasoningStrategy: "openai-effort",
    listModels: true,
    requiresKey: true,
    auth: "bearer",
    // OpenRouter проксирует кеши провайдеров и сообщает cached/cache_write
    // токены. `session_id` прибивает последующие запросы к провайдеру с тёплым кешем.
    cache: {
      mechanism: "auto",
      report: "openai",
      sessionHeader: false,
      requestCachePrompt: false,
      requestPromptCacheKey: false,
      requestSessionId: true,
      requestCacheControl: false,
      requestStreamUsage: true,
    },
  },
  create: openaiCompat,
};

const OPENAI: ProviderSpec = {
  type: "openai",
  label: "OpenAI API",
  baseUrl: "https://api.openai.com/v1",
  capabilities: {
    streaming: true,
    tools: true,
    vision: true,
    reasoningStrategy: "openai-effort",
    listModels: true,
    requiresKey: true,
    auth: "bearer",
    // Автоматический prefix caching. `prompt_cache_key` держит запросы с общим
    // префиксом на одном бэкенде ради более высокого hit-rate.
    cache: {
      mechanism: "auto",
      report: "openai",
      sessionHeader: false,
      requestCachePrompt: false,
      requestPromptCacheKey: true,
      requestSessionId: false,
      requestCacheControl: false,
      requestStreamUsage: true,
    },
  },
  create: openaiCompat,
};

const ANTHROPIC: ProviderSpec = {
  type: "anthropic",
  label: "Anthropic Claude",
  baseUrl: "https://api.anthropic.com",
  capabilities: {
    streaming: false,
    tools: false,
    vision: true,
    reasoningStrategy: "none",
    listModels: false,
    requiresKey: true,
    auth: "header",
    // Явные cache-брейкпоинты; отчёт идёт через собственные usage-поля Anthropic.
    // Неактивно, пока не появится настоящий AnthropicProvider на /v1/messages.
    cache: {
      mechanism: "explicit",
      report: "anthropic",
      sessionHeader: false,
      requestCachePrompt: false,
      requestPromptCacheKey: false,
      requestSessionId: false,
      requestCacheControl: true,
      requestStreamUsage: false,
    },
  },
  // Messages API Anthropic НЕ OpenAI-совместим. Пресет — заглушка до настоящего
  // AnthropicProvider; фабрика пока идёт по OpenAI-кодпасу (сломано), что видно
  // через capabilities.
  create: openaiCompat,
};

const OPENCODE_ZEN: ProviderSpec = {
  type: "opencode-zen",
  label: "OpenCode Zen (opencode.ai/zen)",
  baseUrl: "https://opencode.ai/zen/v1",
  capabilities: {
    streaming: true,
    tools: true,
    vision: false,
    reasoningStrategy: "openai-effort",
    listModels: true,
    requiresKey: true,
    auth: "bearer",
    // Серверный кеш с ценой Cached Read; для sticky-маршрутизации нужен
    // заголовок сессии (`x-opencode-session`).
    cache: {
      mechanism: "auto",
      report: "openai",
      sessionHeader: true,
      requestCachePrompt: false,
      requestPromptCacheKey: false,
      requestSessionId: false,
      requestCacheControl: false,
      requestStreamUsage: true,
    },
  },
  create: openaiCompat,
};

const OPENCODE_GO: ProviderSpec = {
  type: "opencode-go",
  label: "OpenCode Go (opencode.ai/go)",
  baseUrl: "https://opencode.ai/zen/go/v1",
  capabilities: {
    streaming: true,
    tools: true,
    vision: false,
    reasoningStrategy: "openai-effort",
    listModels: true,
    requiresKey: true,
    auth: "bearer",
    cache: {
      mechanism: "auto",
      report: "openai",
      sessionHeader: true,
      requestCachePrompt: false,
      requestPromptCacheKey: false,
      requestSessionId: false,
      requestCacheControl: false,
      requestStreamUsage: true,
    },
  },
  create: openaiCompat,
};

/** Все builtin-пресеты провайдеров. */
export const BUILTIN_PROVIDERS: ProviderSpec[] = [
  OPENAI_COMPAT,
  ...LOCAL_PROVIDER_PRESETS,
  OPENROUTER,
  OPENAI,
  ANTHROPIC,
  OPENCODE_ZEN,
  OPENCODE_GO,
];

/** Фиксированные base URL хостед-провайдеров (без скан-портов / автодетекта моделей). */
export const HOSTED_BASE_URLS: Record<string, string> = {};
for (const spec of BUILTIN_PROVIDERS) {
  if (spec.baseUrl) HOSTED_BASE_URLS[spec.type] = spec.baseUrl;
}
