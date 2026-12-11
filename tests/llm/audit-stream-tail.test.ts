/**
 * Аудит LLM-стрима (HPLL1O): хвост потока без `\n`, tool_calls на `stop`,
 * `data:` без пробела, cleanup таймера, reasoning-only → non-stream.
 * Каждый тест падает без соответствующего фикса.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { OpenAICompatProvider } from "../../src/llm/openai-compat";
import { parseStreamLine, type ToolCallAcc } from "../../src/llm/openai-sse";
import { StreamState } from "../../src/llm/stream-state";
import { runStream, type OpenAIStreamHost } from "../../src/llm/openai-stream";
import type { Chunk } from "../../src/llm/provider";

const encoder = new TextEncoder();

function makeProvider(): OpenAICompatProvider {
  return new OpenAICompatProvider({
    model: "test-model",
    baseUrl: "http://localhost:1234/v1",
    retry: { maxRetries: 0, baseDelay: 1, maxDelay: 1, maxStreamRetries: 0, noDataTimeoutMs: 500 },
  });
}

async function collect(provider: OpenAICompatProvider): Promise<Chunk[]> {
  const chunks: Chunk[] = [];
  for await (const chunk of provider.chat([{ role: "user", content: "hi" }])) chunks.push(chunk);
  return chunks;
}

describe("openai-compat: хвост потока", () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    global.fetch = originalFetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("разбирает последний SSE-кадр без завершающего \\n", async () => {
    const frame = 'data: {"choices":[{"delta":{"content":"хвост"}}]}';
    global.fetch = vi.fn(async () => ({
      ok: true,
      headers: new Map(),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(frame));
          controller.close();
        },
      }),
    })) as unknown as typeof fetch;

    const chunks = await collect(makeProvider());
    expect(chunks.filter((c) => c.type === "text").map((c) => c.content)).toEqual(["хвост"]);
  });
});

describe("openai-sse: tool_calls на finish_reason=stop", () => {
  const frame = (payload: unknown): string => `data: ${JSON.stringify(payload)}`;

  function collectLines(lines: string[], accs: Map<number, ToolCallAcc>) {
    const st = new StreamState();
    const chunks: Chunk[] = [];
    for (const line of lines) {
      for (const chunk of parseStreamLine(line, st, accs, "auto", null)) chunks.push(chunk);
    }
    return { st, chunks };
  }

  it("отдаёт собранный вызов, хотя бэкенд закрыл ответ как stop", () => {
    const accs = new Map<number, ToolCallAcc>();
    const { chunks } = collectLines(
      [
        frame({
          choices: [
            { delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read_file", arguments: "{}" } }] } },
          ],
        }),
        frame({ choices: [{ delta: {}, finish_reason: "stop" }] }),
      ],
      accs,
    );
    const calls = chunks.filter((c) => c.type === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0].toolCall?.name).toBe("read_file");
    // Повторный проход не дублирует вызов.
    expect(accs.size).toBe(0);
  });

  it("не отдаёт незаконченный вызов при finish_reason=length", () => {
    const accs = new Map<number, ToolCallAcc>();
    const { chunks } = collectLines(
      [
        frame({
          choices: [
            { delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read_file", arguments: '{"pa' } }] } },
          ],
        }),
        frame({ choices: [{ delta: {}, finish_reason: "length" }] }),
      ],
      accs,
    );
    expect(chunks.filter((c) => c.type === "tool_call")).toHaveLength(0);
    expect(accs.size).toBe(1);
  });

  it("принимает data: без пробела после двоеточия", () => {
    const accs = new Map<number, ToolCallAcc>();
    const { chunks } = collectLines(['data:{"choices":[{"delta":{"content":"ok"}}]}'], accs);
    expect(chunks.map((c) => c.content)).toEqual(["ok"]);
  });
});

/** Минимальный хост для прямого вызова runStream. */
function hostWith(overrides: Partial<OpenAIStreamHost>): OpenAIStreamHost {
  return {
    model: "m",
    baseUrl: "http://localhost/v1",
    cacheReport: "auto",
    retryConfig: { maxRetries: 0, baseDelay: 1, maxDelay: 1, maxStreamRetries: 0, noDataTimeoutMs: 500 },
    idleTimeoutMs: 500,
    debug: null,
    maxTokensFor: () => 16,
    buildBody: () => ({}),
    resolveSessionId: () => undefined,
    requestSetup: () => ({
      headers: {},
      abortSignal: new AbortController().signal,
      cleanup: () => {},
      isTimeout: () => false,
      flagTimeout: () => {},
      controller: new AbortController(),
    }),
    fetchWithRetry: async () => {
      throw new Error("boom");
    },
    nonStreaming: async () => [],
    sleep: async () => {},
    ...overrides,
  };
}

async function drainStream(host: OpenAIStreamHost): Promise<void> {
  for await (const _chunk of runStream(host, [{ role: "user", content: "hi" }])) {
    // тело важно только для побочных эффектов
  }
}

describe("openai-stream: таймер и reasoning-only", () => {
  it("снимает total-таймер при ошибке fetch", async () => {
    let cleaned = 0;
    const host = hostWith({
      requestSetup: () => ({
        headers: {},
        abortSignal: new AbortController().signal,
        cleanup: () => {
          cleaned += 1;
        },
        isTimeout: () => false,
        flagTimeout: () => {},
        controller: new AbortController(),
      }),
    });
    await expect(drainStream(host)).rejects.toThrow("boom");
    expect(cleaned).toBeGreaterThanOrEqual(1);
  });

  it("reasoning-only обрыв уходит в non-stream fallback", async () => {
    // Reasoning отдаётся первым чтением, обрыв — на следующем (start-enqueue
    // с последующим error() выбросил бы ещё не прочитанный чанк).
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"думаю"}}]}\n\n'),
        );
      },
      pull() {
        throw new Error("stream dropped");
      },
    });
    let nonStreamCalls = 0;
    const host = hostWith({
      fetchWithRetry: async () => ({ ok: true, headers: new Map(), body: stream }) as Response,
      nonStreaming: async () => {
        nonStreamCalls += 1;
        return [
          { type: "reasoning", content: "ещё мышление" },
          { type: "text", content: "ответ" },
        ];
      },
    });
    const chunks: Chunk[] = [];
    for await (const chunk of runStream(host, [{ role: "user", content: "hi" }])) chunks.push(chunk);
    expect(nonStreamCalls).toBe(1);
    expect(chunks.filter((c) => c.type === "text").map((c) => c.content)).toEqual(["ответ"]);
    // Reasoning из фолбэка не дублируется.
    expect(chunks.filter((c) => c.type === "reasoning")).toHaveLength(1);
  });
});
