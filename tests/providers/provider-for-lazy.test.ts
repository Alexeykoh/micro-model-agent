import { describe, it, expect } from "vitest";
import { ProviderManager } from "../../src/modules/providers/manager";
import { ProviderRegistry } from "../../src/modules/providers/registry";
import type { LLMProvider } from "../../src/llm/provider";
import type { ProviderSpec } from "../../src/modules/providers/types";

function makeRegistry(calls: string[]): ProviderRegistry {
  const registry = new ProviderRegistry();
  const spec = (type: string): ProviderSpec => ({
    type,
    label: type,
    baseUrl: `http://${type}/v1`,
    capabilities: {
      streaming: true,
      tools: true,
      vision: false,
      reasoningStrategy: "none",
      listModels: true,
      requiresKey: false,
    },
    create: (opts) => {
      calls.push(`${type}:${opts.model}`);
      return { model: opts.model } as unknown as LLMProvider;
    },
  });
  registry.register(spec("alpha"));
  registry.register(spec("beta"));
  registry.register(spec("gamma"));
  return registry;
}

describe("ProviderManager.providerFor", () => {
  const providerConfig = {
    active: "alpha",
    type: "alpha",
    baseUrl: "http://alpha/v1",
    entries: [
      { type: "alpha", label: "alpha", baseUrl: "http://alpha/v1" },
      { type: "beta", label: "beta", baseUrl: "http://beta/v1" },
      { type: "gamma", label: "gamma", baseUrl: "http://gamma/v1" },
    ],
  };

  it("builds only the requested provider, not the active one first", () => {
    const calls: string[] = [];
    const manager = new ProviderManager(providerConfig, {
      contextWindow: 8000,
      registry: makeRegistry(calls),
    });

    const provider = manager.providerFor("beta", "m1");

    expect(provider.model).toBe("m1");
    expect(calls).toEqual(["beta:m1"]);
    expect(manager.activeName).toBe("alpha");
  });

  it("caches the built provider per provider/model", () => {
    const calls: string[] = [];
    const manager = new ProviderManager(providerConfig, {
      contextWindow: 8000,
      registry: makeRegistry(calls),
    });

    const first = manager.providerFor("beta", "m1");
    const again = manager.providerFor("beta", "m1");
    const otherModel = manager.providerFor("beta", "m2");

    expect(again).toBe(first);
    expect(otherModel).not.toBe(first);
    expect(calls).toEqual(["beta:m1", "beta:m2"]);
  });

  it("throws for an unknown provider without touching active name", () => {
    const manager = new ProviderManager(providerConfig, {
      contextWindow: 8000,
      registry: makeRegistry([]),
    });
    expect(() => manager.providerFor("nope", "m1")).toThrow();
    expect(manager.activeName).toBe("alpha");
  });
});
