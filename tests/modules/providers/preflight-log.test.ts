import { afterEach, describe, expect, it } from "vitest";
import { probeChat } from "../../../src/modules/providers/preflight";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** INV-15: нечитаемое тело ошибки не должно исчезать без следа. */
describe("preflight error-body diagnostics", () => {
  it("logs when the provider error body cannot be read", async () => {
    globalThis.fetch = (async () =>
      ({
        ok: false,
        status: 502,
        text: async () => {
          throw new Error("stream closed");
        },
      }) as unknown as Response) as typeof fetch;

    const logs: string[] = [];
    await expect(
      probeChat({ baseUrl: "http://provider.test/v1", apiKey: "k", model: "m" }, 500, (m) => logs.push(m)),
    ).rejects.toThrow(/HTTP 502/);
    expect(logs[0]).toContain("Provider error body unreadable");
    expect(logs[0]).toContain("stream closed");
  });
});
