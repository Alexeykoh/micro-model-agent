import { describe, expect, it } from "vitest";
import { DeferredBoot } from "../../src/core/bootstrap/deferred-boot";
import { MCPModule } from "../../src/modules/mcp/module";
import { Logger } from "../../src/logger/app-logger";

/**
 * GC9TGK: первый ответ UI не должен ждать фоновых шагов старта.
 * Тест падал бы до правки: `MCPModule.initialize()` ожидал discovery (~5 с),
 * а `DeferredBoot` не существовал.
 */
describe("bootstrap heavy steps are deferred", () => {
  it("DeferredBoot returns immediately and records completion/failure", async () => {
    const boot = new DeferredBoot();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = Date.now();
    const promise = boot.run("slow", gate);
    const kickoffMs = Date.now() - started;

    expect(kickoffMs).toBeLessThan(50);
    expect(boot.pendingNames()).toEqual(["slow"]);
    expect(boot.snapshot()[0]?.settledAt).toBeUndefined();

    release?.();
    await promise;
    expect(boot.pendingNames()).toEqual([]);
    expect(boot.snapshot()[0]?.settledAt).toBeGreaterThanOrEqual(boot.snapshot()[0]!.startedAt);

    const failed = new DeferredBoot();
    await failed.run("broken", Promise.reject(new Error("boom")));
    expect(failed.snapshot()[0]?.error).toBe("boom");
  });

  it("MCP initialize registers configs but does not wait for tool discovery", async () => {
    const logger = new Logger("error");
    // Быстрый stdio-сервер, который не отвечает на initialize: discovery упирается
    // в config.timeout, но initialize должен вернуться до его резолва.
    const cfg = {
      mcpServers: {
        slow: {
          enabled: true,
          name: "slow",
          command: process.execPath,
          args: ["-e", "setTimeout(() => {}, 2000)"],
          timeout: 150,
        },
      },
    };
    const mcp = new MCPModule(cfg as never, logger.child("mcp"));

    const started = Date.now();
    await mcp.initialize();
    const kickoffMs = Date.now() - started;

    expect(kickoffMs).toBeLessThan(100);
    const discovery = mcp.getDiscoveryPromise();
    expect(discovery).toBeDefined();
    // Discovery ещё в полёте: конфиг зарегистрирован, тулы появятся позже.
    expect(mcp.getToolDefinitions().some((tool) => tool.name.includes("connect"))).toBe(true);
    await discovery;
  });
});
