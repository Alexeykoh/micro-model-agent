import { describe, it, expect, beforeEach } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config/defaults";
import type { AppConfig } from "../src/config/types";
import { buildReasoningView } from "../src/modules/webui/settings/reasoning-view";
import {
  setCachedProbeResult,
  resetProbeCache,
  cacheKey,
  rememberReasoningMechanism,
} from "../src/modules/reasoning/probe";
import { createWebUiState } from "../src/modules/webui/state";
import { withServer, doFetch, postJson } from "./helpers/webui-server";

process.env.MMA_REASONING_CACHE = join(tmpdir(), `mma-reasoning-test-${process.pid}.json`);

function testConfig(): AppConfig {
  return structuredClone(DEFAULTS);
}

beforeEach(() => {
  resetProbeCache();
});

describe("buildReasoningView", () => {
  it("resolves openai-effort for the openai preset", () => {
    const config = testConfig();
    config.provider.type = "openai";
    config.provider.baseUrl = "https://api.openai.com/v1";
    config.model = "gpt-5-mini";
    const view = buildReasoningView(config);
    expect(view.strategy).toBe("openai-effort");
    // INV-R10: объявление/пресет — авторитет, проба больше не гейтит.
    expect(view.supported).toBe(true);
    expect(view.mode).toBe("auto");
  });

  it("resolves prompt-tag for lmstudio and none for anthropic", () => {
    const lm = testConfig();
    lm.provider.type = "lmstudio";
    lm.provider.baseUrl = "http://localhost:1234/v1";
    expect(buildReasoningView(lm).strategy).toBe("prompt-tag");

    const anthropic = testConfig();
    anthropic.provider.type = "anthropic";
    expect(buildReasoningView(anthropic).strategy).toBe("none");
  });

  it("falls back to none for an unknown provider type", () => {
    const config = testConfig();
    config.provider.type = "custom-thing";
    expect(buildReasoningView(config).strategy).toBe("none");
  });

  it("prefers the active entry over stale flat fields", () => {
    const config = testConfig();
    config.provider.type = "openai";
    config.provider.baseUrl = "https://api.openai.com/v1";
    config.provider.active = "local";
    config.provider.entries = [
      { type: "openai-compat", label: "local", baseUrl: "http://localhost:11434/v1" },
    ];
    const view = buildReasoningView(config);
    expect(view.strategy).toBe("prompt-tag");
  });

  it("does not let a negative cached probe verdict disable reasoning (INV-R10)", () => {
    const config = testConfig();
    config.provider.type = "openai";
    config.provider.baseUrl = "https://api.openai.com/v1";
    config.model = "gpt-5-mini";
    const key = cacheKey("https://api.openai.com/v1", "gpt-5-mini", "openai-effort", false);
    setCachedProbeResult(key, false);
    expect(buildReasoningView(config).supported).toBe(true);
  });

  it("uses the mechanism the agent actually resolved, not just the preset (INV-R8)", () => {
    const config = testConfig();
    config.provider.type = "lmstudio";
    config.provider.baseUrl = "http://localhost:1234/v1";
    config.model = "qwen/qwen3.5-9b";
    const presetOnly = buildReasoningView(config);
    expect(presetOnly.strategy).toBe("prompt-tag");

    rememberReasoningMechanism("http://localhost:1234/v1", "qwen/qwen3.5-9b", {
      strategy: "openai-effort",
      reasoningOff: true,
      levels: ["low", "medium", "xhigh"],
    });
    const withAgent = buildReasoningView(config);
    expect(withAgent.strategy).toBe("openai-effort");
    expect(withAgent.reasoningOff).toBe(true);
    // UI показывает только реальные уровни эндпоинта — своими именами.
    expect(withAgent.levels).toEqual(["none", "low", "medium", "xhigh"]);
  });

  it("shows only 'none' when the endpoint declares a toggle-only off/on set (LM Studio)", () => {
    const config = testConfig();
    config.provider.type = "lmstudio";
    config.provider.baseUrl = "http://localhost:1234/v1";
    config.model = "qwen/qwen3.5-9b";
    rememberReasoningMechanism("http://localhost:1234/v1", "qwen/qwen3.5-9b", {
      strategy: "openai-effort",
      reasoningOff: true,
      levels: ["off", "on"],
    });
    const view = buildReasoningView(config);
    expect(view.strategy).toBe("openai-effort");
    expect(view.levels).toEqual(["none"]);
  });

  it("offers 'none' for template-kwarg without declared effort levels", () => {
    const config = testConfig();
    config.provider.type = "openai-compat";
    config.provider.baseUrl = "http://host.docker.internal:8080/v1";
    config.model = "toggle-only-model";
    const view = buildReasoningView(config, {
      reachable: true,
      strategy: "template-kwarg",
      reasoningOff: true,
      levels: null,
    });
    expect(view.levels).toEqual(["none"]);
  });

  it("hides reasoning options when the active endpoint is unreachable", () => {
    const config = testConfig();
    config.provider.type = "lmstudio";
    config.provider.baseUrl = "http://localhost:1234/v1";
    config.model = "qwen/qwen3.5-9b";
    rememberReasoningMechanism("http://localhost:1234/v1", "qwen/qwen3.5-9b", {
      strategy: "openai-effort",
      reasoningOff: true,
      levels: ["low", "medium", "xhigh"],
    });

    const view = buildReasoningView(config, { reachable: false });
    expect(view.strategy).toBe("none");
    expect(view.supported).toBe(false);
    expect(view.levels).toBeNull();
    expect(view.reachable).toBe(false);
  });

  it("reports the configured reasoning mode", () => {
    const config = testConfig();
    config.reasoning = { ...config.reasoning!, mode: "high" };
    expect(buildReasoningView(config).mode).toBe("high");
  });
});

describe("GET /api/models reasoning shape", () => {
  it("includes reasoning when a config is wired", async () => {
    const s = createWebUiState();
    s.knownModels = () => ["gpt-5-mini"];
    const config = testConfig();
    config.provider.type = "openai";
    config.provider.baseUrl = "https://api.openai.com/v1";
    config.model = "gpt-5-mini";
    s.config = config;
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/models`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.models).toEqual(["gpt-5-mini"]);
      expect(body.reasoning).toEqual({
        strategy: "openai-effort",
        reasoningOff: false,
        supported: true,
        mode: "auto",
        levels: null,
        defaultLevel: null,
      });
    });
  });

  it("includes resolved vision/video/audio/pdf/tools capabilities for the chip", async () => {
    const s = createWebUiState();
    s.knownModels = () => ["qwen3.8-27b"];
    const config = testConfig();
    config.provider.type = "openai-compat";
    config.provider.baseUrl = "http://host.docker.internal:8080/v1";
    config.model = "qwen3.8-27b";
    s.config = config;
    s.providerReasoning = () => ({
      strategy: "openai-effort",
      reachable: true,
      vision: true,
      video: true,
      audio: false,
      pdf: false,
      tools: true,
    });
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/models`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.capabilities).toEqual({
        vision: true,
        video: true,
        audio: false,
        pdf: false,
        tools: true,
      });
    });
  });

  it("returns the new model's capabilities right in the switch reply", async () => {
    // Stale icons are a lie: the switch response itself must carry the pair's
    // fresh capabilities, not leave the chip on the previous model until SSE.
    const s = createWebUiState();
    const config = testConfig();
    config.provider.type = "openai-compat";
    config.provider.baseUrl = "http://host.docker.internal:8080/v1";
    config.model = "old-model";
    s.config = config;
    s.saveConfig = () => {};
    s.providerReasoning = () => ({ vision: true, video: true, tools: true });
    s.reconfigure = () => {
      config.model = "new-model";
    };

    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/config", { key: "model", value: "new-model" });
      expect(res.status).toBe(200);
      expect(res.json.capabilities).toEqual({
        vision: true,
        video: true,
        audio: false,
        pdf: false,
        tools: true,
      });
    });
  });

  it("retries cold-model capability discovery on a read", async () => {
    const s = createWebUiState();
    s.knownModels = () => ["deepseek-v4-pro-9b"];
    s.knownModelsState = () => ({ models: ["deepseek-v4-pro-9b"], loading: false });
    const config = testConfig();
    config.provider.type = "openai-compat";
    config.provider.baseUrl = "http://host.docker.internal:8080/v1";
    config.model = "deepseek-v4-pro-9b";
    s.config = config;
    let refreshes = 0;
    s.refreshProviderCapabilities = async () => {
      refreshes++;
      return false;
    };
    s.providerReasoning = () => ({
      strategy: "prompt-tag",
      reachable: true,
      needsReprobe: true,
    });

    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/models`);
      const body = (await res.json()) as Record<string, unknown>;
      expect(refreshes).toBe(1);
      expect(body.reasoning).toBeDefined();
    });
  });

  it("does not invent capabilities when the probe is not wired", async () => {
    const s = createWebUiState();
    s.knownModels = () => ["m"];
    const config = testConfig();
    s.config = config;
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/models`);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.capabilities).toBeUndefined();
    });
  });
});
