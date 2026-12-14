import { describe, expect, it } from "vitest";
import { PluginManager } from "../../src/modules/plugins/manager";
import { buildRunnerPlugins } from "../../src/core/bootstrap/session-runner-scope";

describe("buildRunnerPlugins: shared LSP pool safety", () => {
  it("does not register lsp-check in runner scope so session end cannot close the shared pool", () => {
    const main = new PluginManager();
    main.register({ name: "lsp-check", description: "lsp hooks", priority: 15 });
    main.register({ name: "other", description: "other", priority: 1 });
    const runnerExec = {
      getPlugin: () => ({ name: "execution", description: "exec", priority: 1 }),
      getToolDefinitions: () => [],
    } as never;
    const runner = buildRunnerPlugins(main, runnerExec);
    const names = runner.getAllPlugins().map((p) => p.name);
    expect(names).not.toContain("lsp-check");
    expect(names).toContain("other");
  });
});
