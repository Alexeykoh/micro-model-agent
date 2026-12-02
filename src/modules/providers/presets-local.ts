// Локальные builtin-пресеты: фиксированный URL + локальное кеш-поведение.
// src/modules/providers/presets-local.ts
import type { ProviderSpec } from "./types";
import { openaiCompat } from "./presets-shared";

/** LM Studio как first-class провайдер: тот же OpenAI-транспорт,
 *  но свой type — native discovery (`/api/v1/models`: загруженный контекст,
 *  capabilities) и фиксированный дефолтный URL едут с ним, а не прячутся
 *  внутри generic-записи `openai-compat`. */
const LMSTUDIO: ProviderSpec = {
  type: "lmstudio",
  label: "LM Studio (localhost:1234)",
  baseUrl: "http://localhost:1234/v1",
  capabilities: {
    streaming: true,
    tools: true,
    vision: false,
    reasoningStrategy: "prompt-tag",
    listModels: true,
    requiresKey: false,
    auth: "bearer",
    // Тот же локальный KV-кеш, что и у generic openai-compat.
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

/** llama.cpp / llama-swap на localhost:8080: тот же OpenAI-транспорт, но свой
 *  type — фиксированный URL и локальное кеш-поведение едут с пресетом, как у
 *  LM Studio. Точка входа может быть как голым llama-server, так и llama-swap
 *  с несколькими моделями (`/v1/models` отдаёт id и ctx каждой). */
const LLAMACPP: ProviderSpec = {
  type: "llamacpp",
  label: "llama.cpp (localhost:8080)",
  baseUrl: "http://localhost:8080/v1",
  capabilities: {
    streaming: true,
    tools: true,
    // Без mmproj сервер не примет картинки; конкретную модель решает проба
    // (`capabilities.vision`) или override в `modelCapabilities`.
    vision: false,
    // llama.cpp с `--jinja` принимает `reasoning_effort`; бэкенд без него
    // игнорирует поле, поэтому дефолт безопасен и для «голого» сервера.
    reasoningStrategy: "openai-effort",
    listModels: true,
    requiresKey: false,
    auth: "bearer",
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

/** Strata (github.com/Niko1221/Strata, also PolyStrata): локальный движок
 *  инференса, OpenAI-/Anthropic-совместимый API на 127.0.0.1:8080. Отдельный
 *  type, чтобы фиксированный URL и локальное кеш-поведение ехали с пресетом,
 *  а не прятались в generic `openai-compat`. */
const STRATA: ProviderSpec = {
  type: "strata",
  label: "Strata (localhost:8080)",
  baseUrl: "http://localhost:8080/v1",
  capabilities: {
    streaming: true,
    tools: true,
    // Картинки зависят от модели и галочки "Images?" в setup — решает проба
    // (`capabilities.vision`) или override в `modelCapabilities`.
    vision: false,
    // `reasoning_effort: none|low|medium|high` (DETAILS.md).
    reasoningStrategy: "openai-effort",
    reasoningOff: true,
    reasoningLevels: ["none", "low", "medium", "high"],
    listModels: true,
    requiresKey: false,
    auth: "bearer",
    // llama.cpp-подобный движок: локальный KV-кеш, usage в OpenAI-форме.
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

/** Локальные пресеты в порядке показа (после generic `openai-compat`). */
export const LOCAL_PROVIDER_PRESETS: ProviderSpec[] = [LMSTUDIO, LLAMACPP, STRATA];
