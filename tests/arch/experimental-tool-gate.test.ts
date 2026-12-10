import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/tools/registry";
import { registerAllTools } from "../../src/tools/index";
import { ToolExecutor } from "../../src/tools/executor";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import type { ToolContext } from "../../src/tools/types";
import type { PluginManager } from "../../src/tools/types";

/**
 * Гейт экспериментальных тулов: флаг выключен — тула нет в схеме LLM вообще;
 * включён — есть независимо от тегов, но allowlist и ручной disabled главнее;
 * субагент (fork + hard-off) тула не видит.
 */
function names(
  config: Partial<AppConfig>,
  opts?: { overrides?: ToolContext["toolOverrides"]; allowlist?: string[] },
): string[] {
  const registry = new ToolRegistry();
  registerAllTools(registry);
  const ctx = {
    config: { ...DEFAULTS, ...config },
    logger: { debug() {}, warn() {}, info() {}, error() {} },
    activeToolTags: ["core", "file"],
    toolOverrides: opts?.overrides,
    toolAllowlist: opts?.allowlist,
  } as unknown as ToolContext;
  const exec = new ToolExecutor(registry, ctx, {} as PluginManager);
  return exec.getToolDefinitions().map((d) => d.name);
}

describe("experimental tool gate", () => {
  it("hides context when the flag is off", () => {
    expect(names({ experimental: { contextEditing: false } })).not.toContain("context");
  });

  it("shows context when the flag is on, even without its tag", () => {
    expect(names({ experimental: { contextEditing: true } })).toContain("context");
  });

  it("keeps the strict allowlist authoritative", () => {
    const withAllow = names(
      { experimental: { contextEditing: true } },
      { allowlist: ["read_file"] },
    );
    expect(withAllow).not.toContain("context");
  });

  it("respects an explicit per-session disable", () => {
    expect(
      names({ experimental: { contextEditing: true } }, { overrides: { disabled: ["context"] } }),
    ).not.toContain("context");
  });

  it("does not let the per-session enable bypass the flag", () => {
    expect(
      names({ experimental: { contextEditing: false } }, { overrides: { enabled: ["context"] } }),
    ).not.toContain("context");
  });

  it("does not leak into a subagent executor", () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    const ctx = {
      config: { ...DEFAULTS, experimental: { contextEditing: true } },
      logger: { debug() {}, warn() {}, info() {}, error() {} },
      activeToolTags: ["core"],
    } as unknown as ToolContext;
    const exec = new ToolExecutor(registry, ctx, {} as PluginManager);
    expect(exec.getToolDefinitions().map((d) => d.name)).toContain("context");
    const child = exec.fork();
    child.setExperimentalToolsEnabled(false);
    expect(child.getToolDefinitions().map((d) => d.name)).not.toContain("context");
  });
});
