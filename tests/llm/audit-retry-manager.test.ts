/**
 * Аудит LLM-стрима (HPLL1O), пп.4/7/8a/9/10: дренаж retry-тела, probe только
 * активной записи, priority-sort, cap+санитайз ошибки, reasoning-геттеры,
 * диагностика fail-open.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fetchWithRetry } from "../../src/llm/openai-request";
import { OpenAICompatProvider } from "../../src/llm/openai-compat";
import { ProviderManager } from "../../src/modules/providers/manager";
import { withTokenCap } from "../../src/llm/token-cap";
import type {
  ChatOptions,
  Chunk,
  LLMProvider,
  Message,
  ToolDefinition,
} from "../../src/llm/provider";
import { fetchOpenAICompatModelsList } from "../../src/llm/openai-compat-models";
import { setProbeDiagnostic } from "../../src/llm/probe-diagnostics";

const retryConfig = {
  maxRetries: 1,
  baseDelay: 1,
  maxDelay: 1,
  maxStreamRetries: 0,
  noDataTimeoutMs: 500,
};

describe("fetchWithRetry: дренаж тела перед повтором", () => {
  it("отменяет тело retryable-ответа до backoff", async () => {
    const cancel = vi.fn(async () => {});
    const responses = [
      { status: 429, headers: new Map([["retry-after", "0"]]), body: { cancel } },
      { status: 200, headers: new Map(), body: null },
    ];
    let call = 0;
    global.fetch = (async () => responses[call++]) as unknown as typeof fetch;

    const result = await fetchWithRetry(
      {
        retryConfig,
        model: "m",
        baseUrl: "http://localhost/v1",
        sleep: async () => {},
      },
      "http://localhost/v1/chat/completions",
      {},
    );

    expect(result.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe("ProviderManager: probe активной записи и priority-sort", () => {
  it("без explicit active выбирает запись по priority, а не entries[0]", () => {
    const manager = new ProviderManager(
      {
        entries: [
          { type: "openai-compat", label: "b", baseUrl: "http://b", priority: 2 },
          { type: "openai-compat", label: "a", baseUrl: "http://a", priority: 1 },
        ],
      },
      { contextWindow: 8192 },
    );
    expect(manager.activeName).toBe("a");
  });

  it("живая проба не выдаёт vision неактивной записи", () => {
    const manager = new ProviderManager(
      {
        active: "a",
        entries: [
          { type: "openai-compat", label: "b", baseUrl: "http://b", priority: 1 },
          { type: "openai-compat", label: "a", baseUrl: "http://a", priority: 2 },
        ],
      },
      { contextWindow: 8192, probeCapabilities: () => ({ vision: true }) },
    );
    // b идёт первой по priority, но vision есть только у активной a.
    expect(manager.pickFor({ vision: true })).toBe("a");
  });
});

describe("openai-stream: cap + санитайз тела ошибки", () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    global.fetch = originalFetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("режет длинное тело и вычищает секрет", async () => {
    const secret = "sk-abcdefghijklmnopqrstuvwxyz123456";
    const raw = `provider error ${secret} ${"x".repeat(700)}`;
    global.fetch = (async () => ({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      text: async () => raw,
      headers: new Map(),
      body: null,
    })) as unknown as typeof fetch;
    const provider = new OpenAICompatProvider({
      model: "m",
      baseUrl: "http://localhost/v1",
      retry: { ...retryConfig, maxRetries: 0 },
    });

    let message = "";
    try {
      for await (const _chunk of provider.chat([{ role: "user", content: "hi" }])) {
        // ошибка ожидается до чанков
      }
    } catch (err: unknown) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(secret);
    expect(message).not.toContain("x".repeat(600));
  });
});

describe("token-cap: reasoning-геттеры", () => {
  it("пробрасывает reasoningStrategy и reasoningLevels", () => {
    const provider: LLMProvider = {
      model: "m",
      contextWindow: 8192,
      reasoningStrategy: "openai-effort",
      reasoningLevels: ["low", "high"],
      chat: async function* (
        _messages: Message[],
        _tools?: ToolDefinition[],
        _signal?: AbortSignal,
        _options?: ChatOptions,
      ): AsyncGenerator<Chunk> {},
      countTokens: () => 0,
      listModels: async () => [],
    };
    const capped = withTokenCap(provider, 400);
    expect(capped.reasoningStrategy).toBe("openai-effort");
    expect(capped.reasoningLevels).toEqual(["low", "high"]);
  });
});

describe("диагностика fail-open проб", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    setProbeDiagnostic(null);
  });

  it("сбой /models-пробы оставляет сообщение в диагностике", async () => {
    const seen: string[] = [];
    setProbeDiagnostic((msg) => seen.push(msg));
    global.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    await fetchOpenAICompatModelsList("http://localhost:1/v1", undefined, 100);
    expect(seen).toContain("LLM /models probe failed");
  });
});
