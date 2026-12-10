import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import { getConfigValue, setConfigValue } from "../../src/config/registry";
import { CONFIG_DOMAINS, extractDomain } from "../../src/config/domains";

function cfg(): AppConfig {
  return structuredClone(DEFAULTS);
}

describe("decision config keys", () => {
  it("is disabled by default", () => {
    expect(DEFAULTS.decision?.enabled).toBe(false);
    expect(DEFAULTS.decision?.provider).toBe("opencode");
    expect(DEFAULTS.decision?.endpoint).toBe("");
    const got = getConfigValue(cfg(), "decision.enabled");
    expect(got.ok && got.value).toBe(false);
  });

  it("lives in its own domain", () => {
    expect(CONFIG_DOMAINS.decision).toEqual(["decision"]);
    expect(extractDomain(cfg(), "decision")).toHaveProperty("decision");
  });

  it("accepts a valid endpoint, an empty one, and rejects a non-URL", () => {
    const config = cfg();
    const ok = setConfigValue(config, "decision.endpoint", "https://example.com/api/v1/decide");
    expect(ok.ok).toBe(true);
    expect(config.decision?.endpoint).toBe("https://example.com/api/v1/decide");

    expect(setConfigValue(config, "decision.endpoint", "").ok).toBe(true);
    expect(config.decision?.endpoint).toBe("");

    const bad = setConfigValue(config, "decision.endpoint", "not a url");
    expect(bad.ok).toBe(false);
  });

  it("enabling needs no runtime rebuild", () => {
    const result = setConfigValue(cfg(), "decision.enabled", "on");
    expect(result.ok).toBe(true);
    expect(result.ok && result.effects).toEqual([]);
  });

  it("keeps minConfidence inside 0..100 percent", () => {
    const config = cfg();
    expect(setConfigValue(config, "decision.minConfidence", "0").ok).toBe(true);
    expect(setConfigValue(config, "decision.minConfidence", "101").ok).toBe(false);
  });

  it("rejects an empty model and accepts an empty apiKey", () => {
    const config = cfg();
    expect(setConfigValue(config, "decision.model", "").ok).toBe(false);
    expect(setConfigValue(config, "decision.apiKey", "").ok).toBe(true);
  });
});
