// Guard PFT 0QSR5E: readiness-проба opencode-go/zen обязана слать
// `x-opencode-session`. Иначе провайдер отвечает 400 MissingSessionID и
// `/v1/ready` отдаёт 503 при живом бэкенде.
import { afterEach, describe, expect, it } from "vitest";
import { preflightFromConfig } from "../../src/modules/providers/preflight";
import { startAgentService } from "../../src/modules/service/module";
import type { ServiceDeps } from "../../src/modules/service/state";
import { DEFAULTS } from "../../src/config/defaults";
import type { Agent } from "../../src/core/agent";
import { httpJson } from "./http-client";

const realFetch = globalThis.fetch;
const OPENCODE_TYPES = ["opencode-go", "opencode-zen"];

interface ProbeCall {
  url: string;
  headers: Record<string, string>;
}

/** Скриптовый провайдер: без sticky-заголовка — 400, с ним — chat-ответ. */
function stubProvider(calls: ProbeCall[], requireSession = true): void {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    const ready = !requireSession || Boolean(headers["x-opencode-session"]);
    return new Response(
      JSON.stringify(
        ready ? { choices: [{ message: { content: "ok" } }] } : { error: "MissingSessionID" },
      ),
      { status: ready ? 200 : 400, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

/** Конфиг с активной записью opencode-* и отличными legacy-плоскими полями. */
function providerConfig(type: string) {
  return {
    type: "openai-compat",
    active: "Work",
    entries: [
      { type: "lmstudio", label: "Home", baseUrl: "http://home.invalid/v1", apiKey: "h" },
      { type, label: "Work", baseUrl: "http://work.invalid/v1", apiKey: "w" },
    ],
    baseUrl: "http://legacy.invalid/v1",
    apiKey: "legacy",
  };
}

function makeDeps(type: string): ServiceDeps {
  const config = structuredClone(DEFAULTS);
  config.service.host = "127.0.0.1";
  config.service.port = 0;
  config.service.token = undefined;
  config.provider = providerConfig(type);
  return { agent: {} as unknown as Agent, config };
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  globalThis.fetch = realFetch;
});

describe("preflightFromConfig: тип активного провайдера", () => {
  for (const type of OPENCODE_TYPES) {
    it(`${type}: проба наследует тип активной записи`, async () => {
      const calls: ProbeCall[] = [];
      stubProvider(calls);

      const res = await preflightFromConfig({
        config: { provider: providerConfig(type), model: "m" },
      });

      expect(res.ok).toBe(true);
      expect(res.reason).toBe("ok");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toContain("http://work.invalid/v1");
      expect(calls[0]!.headers["x-opencode-session"]).toBeTruthy();
    });
  }

  it("обычный провайдер не получает opencode-заголовок", async () => {
    const calls: ProbeCall[] = [];
    stubProvider(calls, false);

    const res = await preflightFromConfig({
      config: {
        provider: { type: "openai-compat", baseUrl: "http://local.invalid/v1", apiKey: "k" },
        model: "m",
      },
    });

    expect(res.ok).toBe(true);
    expect(calls[0]!.headers["x-opencode-session"]).toBeUndefined();
  });
});

describe("readiness opencode-*", () => {
  for (const type of OPENCODE_TYPES) {
    it(`/v1/ready отдаёт 200 для ${type}`, async () => {
      const calls: ProbeCall[] = [];
      stubProvider(calls);
      const svc = startAgentService(makeDeps(type));
      stop = svc.stop;
      const url = await svc.url;

      const res = await httpJson(`${url}/v1/ready`);

      expect(res.status).toBe(200);
      expect(res.json.status).toBe("ready");
      expect(calls.some((c) => Boolean(c.headers["x-opencode-session"]))).toBe(true);
    });
  }
});
