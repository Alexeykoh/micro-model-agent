// Guard: timeoutMs из PreflightContext доезжает до preflightProvider.
// Health передаёт сюда 8 с, чтобы холодный opencode-go не давал ложный 503.
import { afterEach, describe, expect, it } from "vitest";
import { preflightFromConfig } from "../../src/modules/providers/preflight";

const realFetch = globalThis.fetch;

/** Скриптовый fetch: отвечает через delayMs, уважает abort-сигнал. */
function stubSlowProvider(delayMs: number): void {
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const config = {
  config: {
    provider: { type: "openai-compat", baseUrl: "http://slow.invalid/v1", apiKey: "k" },
    model: "m",
  },
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("preflight: таймаут контекста", () => {
  it("короткий таймаут даёт timeout, длинный — успех", async () => {
    stubSlowProvider(80);

    const timedOut = await preflightFromConfig({ ...config, timeoutMs: 20 });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.reason).toBe("timeout");

    const ok = await preflightFromConfig({ ...config, timeoutMs: 500 });
    expect(ok.ok).toBe(true);
    expect(ok.reason).toBe("ok");
  });
});
