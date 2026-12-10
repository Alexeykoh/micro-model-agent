import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import { ToolRegistry } from "../../src/tools/registry";
import { ToolExecutor } from "../../src/tools/executor";
import { jevDecideTool } from "../../src/tools/jev-decide";
import type { ToolContext } from "../../src/tools/types";

function config(enabled: boolean): AppConfig {
  const cfg = structuredClone(DEFAULTS);
  cfg.decision = {
    enabled,
    provider: "opencode",
    endpoint: "",
    apiKey: "",
    model: "jev-1.13-free",
    timeoutMs: 8000,
    minConfidence: 0,
  };
  return cfg;
}

function executor(enabled: boolean): ToolExecutor {
  const registry = new ToolRegistry();
  registry.register(jevDecideTool, "core");
  const ctx = {
    config: config(enabled),
    baseDir: process.cwd(),
    activeToolTags: ["file", "code"],
    logger: { info() {}, error() {}, warn() {}, debug() {} },
  } as unknown as ToolContext;
  return new ToolExecutor(registry, ctx, { getAllPlugins: () => [] });
}

describe("jev_decide visibility", () => {
  it("is in the default schema when the decision layer is enabled", () => {
    const names = executor(true).getToolDefinitions().map((t) => t.name);
    expect(names).toContain("jev_decide");
  });

  it("is absent from the schema when the layer is disabled", () => {
    const names = executor(false).getToolDefinitions().map((t) => t.name);
    expect(names).not.toContain("jev_decide");
  });

  it("cannot be executed directly while disabled", async () => {
    const result = await executor(false).execute({
      id: "call-1",
      name: "jev_decide",
      arguments: { state: "x", questions: { q: { type: "noul" } } },
    });
    expect(result.success).toBe(false);
  });
});
