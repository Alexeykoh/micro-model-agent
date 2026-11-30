import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Гейт неблокирующего старта (GC9TGK, источник — webui-latency-design §8).
 *
 * Четыре шага, которые раньше висели в ожидаемом пути `bootstrap()` и задерживали
 * первый ответ UI: buildIndex, discovery MCP, startup-проба модели и проверки
 * PATH через spawnSync. Правка считается завершённой, когда ни один из этих
 * вызовов больше не стоит под `await` в bootstrap-файлах.
 */
const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const src = (rel: string): string => readFileSync(resolve(ROOT, "src", rel), "utf-8");

describe("architecture: bootstrap does not await heavy startup steps", () => {
  it("environment checks do not spawn child processes synchronously", () => {
    expect(src("core/environment.ts")).not.toMatch(/\bspawnSync\b/);
  });

  it("workspace phase starts buildIndex without awaiting it", () => {
    expect(src("core/bootstrap/workspace-phase.ts")).not.toMatch(
      /await\s+[\w.]*buildIndex\s*\(/,
    );
  });

  it("provider phase does not await the startup capabilities probe", () => {
    expect(src("core/bootstrap/provider-phase.ts")).not.toMatch(
      /await\s+probeStartupCapabilities\s*\(/,
    );
  });

  it("MCP initialize does not await discovery of all tools", () => {
    expect(src("modules/mcp/module.ts")).not.toMatch(/await\s+this\.discoverAllTools\s*\(/);
  });

  it("bootstrap owns a deferred-boot registry for the background steps", () => {
    const boot = src("core/bootstrap.ts");
    expect(boot).toMatch(/new\s+DeferredBoot\s*\(/);
    expect(boot).toMatch(/deferredBoot/);
  });

  it("MCP discovery refreshes the prompt block collected before it resolves", () => {
    const phase = src("core/bootstrap/modules-phase.ts");
    expect(phase).toMatch(/subscribeMcpDiscovery\s*\(/);
    const sync = src("core/bootstrap/mcp-discovery-sync.ts");
    expect(sync).toMatch(/refreshMcpPromptBlock\s*\(/);
    expect(sync).toMatch(/block\.content\s*=/);
  });
});
