// Strata (and its PolyStrata fork) is a first-class local preset: the type,
// localhost URL and llama.cpp-like cache/reasoning behaviour ship with the
// product instead of hiding inside a generic openai-compat entry.
import { describe, it, expect } from "vitest";
import {
  BUILTIN_PROVIDERS,
  HOSTED_BASE_URLS,
  createProvider,
  defaultRegistry,
} from "../src/modules/providers/index";

describe("Strata provider preset", () => {
  const preset = BUILTIN_PROVIDERS.find((p) => p.type === "strata");

  it("is registered with the local Strata endpoint", () => {
    expect(defaultRegistry().get("strata")).toBeDefined();
    expect(preset?.baseUrl).toBe("http://localhost:8080/v1");
    expect(HOSTED_BASE_URLS.strata).toBe("http://localhost:8080/v1");
    expect(preset?.capabilities.requiresKey).toBe(false);
    expect(preset?.capabilities.listModels).toBe(true);
    expect(preset?.capabilities.tools).toBe(true);
  });

  it("declares Strata's reasoning effort levels and local cache", () => {
    expect(preset?.capabilities.reasoningStrategy).toBe("openai-effort");
    expect(preset?.capabilities.reasoningOff).toBe(true);
    expect(preset?.capabilities.reasoningLevels).toEqual(["none", "low", "medium", "high"]);
    const cache = preset?.capabilities.cache;
    expect(cache?.mechanism).toBe("local");
    expect(cache?.report).toBe("openai");
    expect(cache?.requestStreamUsage).toBe(true);
  });

  it("builds a working OpenAI-compatible provider", () => {
    const provider = createProvider("strata", {
      model: "qwen3.8-flash-next-coder",
      baseUrl: "http://localhost:8080/v1",
      contextWindow: 262144,
    });
    expect(provider.model).toBe("qwen3.8-flash-next-coder");
    expect(provider.contextWindow).toBe(262144);
  });
});
