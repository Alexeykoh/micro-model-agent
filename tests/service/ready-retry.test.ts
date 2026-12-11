// Guard: транзиентный отказ readiness не «залипает» на 30 с.
// Первый запрос видит отказ провайдера (503), второй обязан перепроверить
// и отдать 200, если провайдер уже отвечает. Ошибка не кэшируется.
import { afterEach, describe, expect, it } from "vitest";
import { startAgentService } from "../../src/modules/service/module";
import type { ServiceDeps } from "../../src/modules/service/state";
import { DEFAULTS } from "../../src/config/defaults";
import type { Agent } from "../../src/core/agent";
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

describe("readiness: отказ не кэшируется", () => {
  it("после 503 следующий запрос видит восстановление провайдера", async () => {
    let calls = 0;
    const deps = makeDeps();
    deps.preflight = async () => {
      calls += 1;
      return calls === 1 ? { ok: false, reason: "unreachable" } : { ok: true, reason: "ok" };
    };
    const svc = startAgentService(deps);
    stop = svc.stop;
    const url = await svc.url;

    const first = await httpJson(`${url}/v1/ready`);
    expect(first.status).toBe(503);
    expect(first.json.type).toContain("provider-unavailable");

    const second = await httpJson(`${url}/v1/ready`);
    expect(second.status).toBe(200);
    expect(second.json.status).toBe("ready");
    expect(calls).toBe(2);
  });
});
