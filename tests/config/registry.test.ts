import { describe, expect, it } from "bun:test";
import { DEFAULTS } from "../../src/config/defaults";
import {
  captureConfigSnapshot,
  getConfigValue,
  resolveConfigKey,
  setConfigValue,
  setProviderMemoryApplier,
  keysForGroup,
} from "../../src/config/registry";
import { syncProviderModelMemory } from "../../src/modules/providers/memory";
import type { AppConfig } from "../../src/config/types";

// INV-19: память моделей провайдера — домен провайдеров; в проде апплер ставит
// provider-phase. Тест регистрирует его, как это делает bootstrap.
setProviderMemoryApplier(syncProviderModelMemory);

function freshConfig(): AppConfig {
  return structuredClone(DEFAULTS);
}

describe("config registry", () => {
  it("resolves canonical keys and aliases to the same definition", () => {
    expect(resolveConfigKey("contextBudget.systemPrompt")?.key).toBe(
      "contextBudget.systemPrompt",
    );
    expect(resolveConfigKey("context.system")?.key).toBe("contextBudget.systemPrompt");
    expect(resolveConfigKey("context.window")?.key).toBe("contextWindow");
    expect(resolveConfigKey("nope")).toBeNull();
  });

  it("reads a value", () => {
    const cfg = freshConfig();
    const got = getConfigValue(cfg, "model");
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.display).toBe(DEFAULTS.model);
  });

  it("sets a string key and reports rebuild effects", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "model", "some/model");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.effects).toContain("provider.rebuild");
      expect(cfg.model).toBe("some/model");
    }
  });

  it("sets via alias", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "context.window", "64000");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.key).toBe("contextWindow");
    expect(cfg.contextWindow).toBe(64000);
  });

  it("accepts percentages for shares", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "contextBudget.systemPrompt", "10%");
    expect(res.ok).toBe(true);
    expect(cfg.contextBudget.systemPrompt).toBeCloseTo(0.1);
  });

  it("rejects out-of-range shares", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "contextBudget.systemPrompt", "0.99");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("invalid-value");
  });

  it("caps maxToolIterations so a typo cannot disable the turn limit", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "maxToolIterations", "999999999");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("invalid-value");
    expect(cfg.maxToolIterations).toBe(DEFAULTS.maxToolIterations);
    // Разумное значение и сам потолок по-прежнему принимаются.
    expect(setConfigValue(cfg, "maxToolIterations", "500").ok).toBe(true);
    expect(setConfigValue(cfg, "maxToolIterations", "1000").ok).toBe(true);
  });

  it("enforces system + reserve <= 0.95", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "contextBudget.systemPrompt", "0.9");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("combined");
  });

  it("parses booleans for showReasoning", () => {
    const cfg = freshConfig();
    expect(setConfigValue(cfg, "showReasoning", "off").ok).toBe(true);
    expect(cfg.showReasoning).toBe(false);
    expect(setConfigValue(cfg, "showReasoning", "on").ok).toBe(true);
    expect(cfg.showReasoning).toBe(true);
  });

  it("round-trips security.network.allowLoopback (off by default, no reconfigure)", () => {
    const cfg = freshConfig();
    const read = getConfigValue(cfg, "security.network.allowLoopback");
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.display).toBe("off");
    const res = setConfigValue(cfg, "security.network.allowLoopback", "on");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.effects).toEqual([]);
    expect(cfg.security?.network.allowLoopback).toBe(true);
  });

  it("round-trips security.network.allowedHosts (empty by default, no reconfigure)", () => {
    const cfg = freshConfig();
    const read = getConfigValue(cfg, "security.network.allowedHosts");
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.display).toBe("");
    const res = setConfigValue(cfg, "security.network.allowedHosts", "b4390, *.local");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.effects).toEqual([]);
    expect(cfg.security?.network.allowedHosts).toEqual(["b4390", "*.local"]);
  });

  it("sets reasoning.mode enum", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "reasoning.mode", "high");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.effects).toContain("reasoning.reload");
    expect(cfg.reasoning?.mode).toBe("high");
  });

  it("rejects read-only keys", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "version", "9.9.9");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("read-only");
  });

  it("rejects unknown keys", () => {
    const cfg = freshConfig();
    const res = setConfigValue(cfg, "does.not.exist", "1");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("unknown-key");
  });

  it("groups keys by canonical prefix", () => {
    const keys = keysForGroup("contextBudget").map((d) => d.key);
    expect(keys).toEqual(["contextBudget.systemPrompt", "contextBudget.responseReserve", "contextBudget.compactionThreshold", "contextBudget.compactionMinLoad", "contextBudget.policy", "contextBudget.compactionSummary", "contextBudget.overflowCooldown", "contextBudget.toolResultKeep", "contextBudget.toolDigest", "contextBudget.admitMaxTokens", "contextBudget.notesPath", "contextBudget.ledgerMax", "contextBudget.calibrationWarmup", "contextBudget.ratioFloor"]);
  });

  it("reads modelLoad.evalBatchSize from DEFAULTS and returns a pure value", () => {
    expect(DEFAULTS.modelLoad.evalBatchSize).toBe(512);
    const cfg = freshConfig();
    expect(getConfigValue(cfg, "modelLoad.evalBatchSize").value).toBe(512);
    expect(setConfigValue(cfg, "modelLoad.evalBatchSize", "256").ok).toBe(true);
    expect(cfg.modelLoad?.evalBatchSize).toBe(256);
  });

  it("does not mutate config when a data-policy getter reads a missing section", () => {
    const cfg = freshConfig();
    delete cfg.security;
    const read = getConfigValue(cfg, "security.dataPolicy.enabled");
    expect(read.ok).toBe(true);
    expect(cfg.security).toBeUndefined();
  });

  it("allows empty optional strings via strOpt", () => {
    const cfg = freshConfig();
    expect(resolveConfigKey("security.auditNotifier.filePath")?.allowEmpty).toBe(true);
    expect(setConfigValue(cfg, "security.auditNotifier.filePath", "").ok).toBe(true);
  });

  it("captures a boot snapshot", () => {
    const cfg = freshConfig();
    const snap = captureConfigSnapshot(cfg);
    expect(snap.get("model")).toBe(DEFAULTS.model);
    expect(snap.get("contextWindow")).toBe(DEFAULTS.contextWindow);
  });

  it("remembers the last model per provider and restores it on switch", () => {
    const cfg = freshConfig();
    cfg.provider = {
      active: "a",
      entries: [
        { type: "openai-compat", label: "a", baseUrl: "http://a/v1" },
        { type: "openai-compat", label: "b", baseUrl: "http://b/v1" },
      ],
      type: "openai-compat",
      baseUrl: "http://a/v1",
    };

    expect(setConfigValue(cfg, "model", "model-a").ok).toBe(true);
    expect(cfg.provider.models).toEqual({ a: "model-a" });

    // `b` has no memory yet → the model is cleared, not inherited from `a`.
    expect(setConfigValue(cfg, "provider.active", "b").ok).toBe(true);
    expect(cfg.model).toBe("");

    expect(setConfigValue(cfg, "model", "model-b").ok).toBe(true);
    expect(cfg.provider.models).toEqual({ a: "model-a", b: "model-b" });

    // Switching back restores what `a` used last.
    expect(setConfigValue(cfg, "provider.active", "a").ok).toBe(true);
    expect(cfg.model).toBe("model-a");
  });

  it("does not mutate the provider domain on its own (INV-19)", () => {
    setProviderMemoryApplier(null);
    try {
      const cfg = freshConfig();
      cfg.provider = {
        active: "a",
        entries: [{ type: "openai-compat", label: "a", baseUrl: "http://a/v1" }],
        type: "openai-compat",
        baseUrl: "http://a/v1",
      };
      expect(setConfigValue(cfg, "model", "m").ok).toBe(true);
      // Без доменного апплера слой конфига не трогает `provider.models` — память
      // моделей принадлежит провайдерному домену, не реестру.
      expect(cfg.provider.models ?? {}).toEqual({});
    } finally {
      setProviderMemoryApplier(syncProviderModelMemory);
    }
  });

  it("mirrors legacy flat fields from the active entry on provider switch", () => {
    const cfg = freshConfig();
    cfg.provider = {
      active: "a",
      entries: [
        { type: "openai-compat", label: "a", baseUrl: "http://a/v1" },
        { type: "opencode-go", label: "b", baseUrl: "https://go/v1", apiKey: "k" },
      ],
      type: "openai-compat",
      baseUrl: "http://a/v1",
    };

    expect(setConfigValue(cfg, "provider.active", "b").ok).toBe(true);
    expect(cfg.provider.type).toBe("opencode-go");
    expect(cfg.provider.baseUrl).toBe("https://go/v1");
    expect(cfg.provider.apiKey).toBe("k");

    // Unknown name is rejected: active and flat fields stay untouched.
    const bad = setConfigValue(cfg, "provider.active", "nope");
    expect(bad.ok).toBe(false);
    expect(cfg.provider.active).toBe("b");
    expect(cfg.provider.baseUrl).toBe("https://go/v1");
  });
});

describe("web search provider config", () => {
  it("defaults to DuckDuckGo and rejects an unknown provider", () => {
    const cfg = freshConfig();
    expect(getConfigValue(cfg, "webSearch.provider").value).toBe("duckduckgo");
    expect(setConfigValue(cfg, "webSearch.provider", "tavily").ok).toBe(true);
    expect(cfg.webSearch?.provider).toBe("tavily");

    const bad = setConfigValue(cfg, "webSearch.provider", "google");
    expect(bad.ok).toBe(false);
    expect(cfg.webSearch?.provider).toBe("tavily");
  });

  it("stores the API key trimmed and clears it on an empty value", () => {
    const cfg = freshConfig();
    expect(setConfigValue(cfg, "webSearch.apiKey", "  secret-key  ").ok).toBe(true);
    expect(cfg.webSearch?.apiKey).toBe("secret-key");

    expect(setConfigValue(cfg, "webSearch.apiKey", "").ok).toBe(true);
    expect(cfg.webSearch?.apiKey).toBeUndefined();
  });

  it("round-trips the SearXNG base URL", () => {
    const cfg = freshConfig();
    expect(setConfigValue(cfg, "webSearch.baseUrl", "https://searx.example.org").ok).toBe(true);
    expect(getConfigValue(cfg, "webSearch.baseUrl").value).toBe("https://searx.example.org");
    expect(setConfigValue(cfg, "webSearch.baseUrl", "").ok).toBe(true);
    expect(getConfigValue(cfg, "webSearch.baseUrl").value).toBe("");
  });

  it("keeps result images opt-in with a capped count", () => {
    const cfg = freshConfig();
    expect(DEFAULTS.webSearch?.images).toBe(false);
    expect(getConfigValue(cfg, "webSearch.images").value).toBe(false);
    expect(getConfigValue(cfg, "webSearch.maxImages").value).toBe(2);

    expect(setConfigValue(cfg, "webSearch.images", "true").ok).toBe(true);
    expect(cfg.webSearch?.images).toBe(true);
    expect(setConfigValue(cfg, "webSearch.maxImages", "5").ok).toBe(true);
    expect(cfg.webSearch?.maxImages).toBe(5);
    expect(setConfigValue(cfg, "webSearch.maxImages", "9").ok).toBe(false);
    expect(cfg.webSearch?.maxImages).toBe(5);
  });
});
