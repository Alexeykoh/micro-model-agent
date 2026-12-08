// Объявленный список effort — авторитет для выключателя reasoning (INV-R7):
// лениентный шлюз (opencode-go) отвечает 200 на любой `reasoning_effort`, но
// `none` не соблюдает (deepseek-v4.1-flash), поэтому эмпирика без объявления
// выключателя не должна его выдумывать.
import { describe, it, expect, afterEach } from "vitest";
import { discoverCapabilities } from "../../src/core/agent/provider-probes";

let server: ReturnType<typeof Bun.serve> | undefined;
let chatRequests = 0;

function start(models: unknown[]): string {
  chatRequests = 0;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/v1/models")) return Response.json({ data: models });
      if (url.pathname.endsWith("/chat/completions")) {
        chatRequests++;
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return `http://127.0.0.1:${server.port}/v1`;
}

function model(reasoning: Record<string, unknown>) {
  return { id: "deepseek-v4.1-flash", capabilities: { reasoning } };
}

const endpoint = (baseUrl: string) => ({ baseUrl, type: "opencode-go" });

afterEach(() => {
  server?.stop(true);
  server = undefined;
});

describe("reasoning off-switch discovery", () => {
  it("does not infer an off-switch from a lenient gateway when declared efforts exclude none", async () => {
    const base = start([model({ supported: true, effort: ["low", "high", "max"] })]);
    const r = await discoverCapabilities(endpoint(base), "deepseek-v4.1-flash");

    expect(r.capabilities?.reasoningStrategy).toBe("openai-effort");
    expect(r.capabilities?.reasoningLevels).toEqual(["low", "high", "max"]);
    expect(r.capabilities?.reasoningOff).toBe(false);
    // Никакого `reasoning_effort:"none"` в сеть — объявленного списка достаточно.
    expect(chatRequests).toBe(0);
  });

  it("treats a declared none effort as the off-switch without probing", async () => {
    const base = start([model({ supported: true, effort: ["none", "high"] })]);
    const r = await discoverCapabilities(endpoint(base), "deepseek-v4.1-flash");

    expect(r.capabilities?.reasoningOff).toBe(true);
    expect(chatRequests).toBe(0);
  });

  it("treats an explicit toggle flag as the off-switch", async () => {
    const base = start([
      model({ supported: true, toggle: true, effort: ["low", "medium", "xhigh"] }),
    ]);
    const r = await discoverCapabilities(endpoint(base), "deepseek-v4.1-flash");

    expect(r.capabilities?.reasoningOff).toBe(true);
    expect(r.capabilities?.reasoningLevels).toEqual(["low", "medium", "xhigh"]);
    expect(chatRequests).toBe(0);
  });
});
