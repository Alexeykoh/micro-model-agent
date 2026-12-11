/**
 * Аудит ядра 2026-12-11 (Medium): OTel span `agent.run` закрывается и при
 * throw внутри цикла — иначе телеметрия теряет провалившийся ход.
 */
import { describe, it, expect, afterEach } from "bun:test";
import { executeAgentLoop } from "../../src/core/agent/loop-run";
import { createOtelAdapter, getOtelAdapter } from "../../src/modules/otel/adapter";

const origFetch = globalThis.fetch;

afterEach(() => {
  (globalThis as { fetch: typeof fetch }).fetch = origFetch;
});

describe("executeAgentLoop OTel span", () => {
  it("ends the agent.run span with error status when the loop throws", async () => {
    const bodies: string[] = [];
    (globalThis as { fetch: typeof fetch }).fetch = (async (_url, init) => {
      bodies.push(String((init as { body?: string })?.body ?? ""));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    createOtelAdapter({ enabled: true, endpoint: "https://collector:4318", serviceName: "mma" });

    const ctx = {
      deps: {
        config: { maxToolIterations: 1 },
        contextManager: { standingDirectives: { clear: () => {} } },
      },
      loopSetupHost: () => {
        throw new Error("setup exploded");
      },
    } as never;

    await expect(executeAgentLoop(ctx, "go", {} as never)).rejects.toThrow("setup exploded");

    await getOtelAdapter().flush();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("gen_ai.status");
    expect(bodies[0]).toContain("error");
    expect(bodies[0]).toContain("setup exploded");
  });
});
