import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/tools/registry";
import { registerAllTools } from "../../src/tools/index";
import { ToolExecutor } from "../../src/tools/executor";
import { buildHiddenToolsBlock } from "../../src/tools/hidden-tools-block";
import { clearExperimentalDirectives } from "../../src/core/context/standing-directives";
import { assembleDynamicPromptBlocks } from "../../src/core/prompt-assembler";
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

  it("keeps the disabled experimental tool out of the locked catalog", () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    const all = registry.getAll();
    const off = buildHiddenToolsBlock(all, ["core", "file"], undefined, []);
    expect(off).not.toContain("context");
    // Включённый тул не «locked»: он уже callable в схеме.
    const on = buildHiddenToolsBlock(all, ["core", "file"], undefined, ["context"]);
    expect(on).not.toContain("context");
  });

  it("rejects an execution attempt while the flag is off, even if manually enabled", async () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    const ctx = {
      config: { ...DEFAULTS, experimental: { contextEditing: false } },
      logger: { debug() {}, warn() {}, info() {}, error() {} },
      activeToolTags: ["core", "experimental"],
      toolOverrides: { enabled: ["context"] },
    } as unknown as ToolContext;
    const exec = new ToolExecutor(registry, ctx, {} as PluginManager);
    const result = await exec.execute({ id: "c1", name: "context", arguments: { op: "stats" } });
    expect(result.success).toBe(false);
    expect(result.output).toContain("experimental");
  });

  it("clears board and focus directives when the flag is off", () => {
    const registry = new Map<string, string>([
      ["board:task", "[Context task]\nship it"],
      ["context_focus", "keep decisions"],
      ["directive:other", "unrelated"],
    ]);
    clearExperimentalDirectives(registry);
    expect([...registry.keys()]).toEqual(["directive:other"]);
  });

  it("omits the playbook prompt block when the flag is off", () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    const playbook = {
      renderBlock: () => ({
        source: "core",
        label: "playbook",
        content: "## Playbook\n- [p1] lesson",
        priority: "normal" as const,
        essential: false,
        estimatedTokens: 5,
      }),
    };
    const base = {
      model: "test",
      skillsModule: { getSystemPromptBlock: () => null },
      sessionModule: { getSystemPromptBlock: () => null },
      indexerModule: { getSystemPromptBlock: () => null },
      registry,
      activeTags: ["core"],
    };
    const off = assembleDynamicPromptBlocks({ ...base, playbook, experimentalTools: [] });
    expect(off.some((b) => b.label === "playbook")).toBe(false);
    const on = assembleDynamicPromptBlocks({
      ...base,
      playbook,
      experimentalTools: ["context"],
    });
    expect(on.some((b) => b.label === "playbook")).toBe(true);
  });
});
