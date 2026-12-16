import { describe, expect, it } from "vitest";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { projectSearchQuery } from "../../src/tools/web-search";
import type { ToolContext } from "../../src/tools/types";
import type { AppConfig } from "../../src/config/types";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";

function toolCtx(policy: DataPolicyConfig): ToolContext {
  return {
    config: { security: { dataPolicy: policy } } as unknown as AppConfig,
    baseDir: "C:\\work\\proj",
  } as ToolContext;
}

/** Конфиг, чтение customRules которого бросает ошибку классификатора. */
function throwingPolicy(over: Partial<DataPolicyConfig> = {}): DataPolicyConfig {
  const config = { ...DEFAULT_DATA_POLICY, ...over };
  Object.defineProperty(config, "customRules", {
    get() {
      throw new Error("classifier exploded");
    },
  });
  return config;
}

describe("web_search failClosed", () => {
  it("hides the query when the classifier throws and failClosed=true", () => {
    const out = projectSearchQuery("secret C:\\work\\workflow", toolCtx(throwingPolicy()));
    expect(out).toBe("[query hidden by DLP]");
  });

  it("passes the query through when failClosed=false", () => {
    const raw = "secret C:\\work\\workflow";
    const out = projectSearchQuery(raw, toolCtx(throwingPolicy({ failClosed: false })));
    expect(out).toBe(raw);
  });

  it("normal projection still masks paths/secrets", () => {
    const out = projectSearchQuery("open C:\\work\\proj\\a key=sk-abcdefghij0123456789", toolCtx(DEFAULT_DATA_POLICY));
    expect(out).not.toContain("C:\\work\\proj");
    expect(out).not.toContain("sk-abcdefghij0123456789");
  });
});
