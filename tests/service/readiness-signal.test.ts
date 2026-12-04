/**
 * INV-15: упавшая readiness-проба возвращала только `503` клиенту. Для разбора
 * инцидента вне хода нужен след в `app.jsonl` (`provider_degraded`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAgentService } from "../../src/modules/service/module";
import { DEFAULTS } from "../../src/config/defaults";
import type { Agent } from "../../src/core/agent";
import type { ServiceDeps } from "../../src/modules/service/state";
import { httpJson } from "./http-client";

function makeDeps(overrides: Partial<ServiceDeps> = {}): ServiceDeps {
  const config = structuredClone(DEFAULTS);
  config.service.host = "127.0.0.1";
  config.service.port = 0;
  config.service.token = undefined;
  return { agent: {} as unknown as Agent, config, ...overrides };
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe("readiness probe signal", () => {
  it("writes provider_degraded when the probe reports not ready", async () => {
    const logSilent = vi.fn();
    const deps = makeDeps({
      preflight: async () => ({ ok: false, reason: "provider offline" }),
      logger: { logSilent },
    });
    const svc = startAgentService(deps);
    stop = svc.stop;
    const url = await svc.url;

    const res = await httpJson(`${url}/v1/ready`);

    expect(res.status).toBe(503);
    const call = logSilent.mock.calls.find((c) => String(c[1]).includes("provider.health_probe"));
    expect(call).toBeDefined();
    expect(call![0]).toBe("warn");
    expect(call![2]).toMatchObject({
      source: "module:service",
      operation: "provider.health_probe",
      kind: "degraded",
      cause: "provider offline",
    });
  });
});
