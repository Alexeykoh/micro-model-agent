import { describe, expect, it } from "vitest";
import { DeferredBoot } from "../../src/core/bootstrap/deferred-boot";
import {
  refreshMcpPromptBlock,
  subscribeMcpDiscovery,
} from "../../src/core/bootstrap/mcp-discovery-sync";
import { buildMcpPromptBlock } from "../../src/modules/mcp/tool-shape";
import { MCPModule } from "../../src/modules/mcp/module";
import { Logger } from "../../src/logger/app-logger";
import { ToolRegistry, type RegisteredTool } from "../../src/tools/registry";
import { registerOwnedTools } from "../../src/core/module-host";
import type { PromptBlock } from "../../src/core/types";

// Fake MCP server: answers initialize + tools/list over JSON-RPC/NDJSON.
const ECHO_SERVER = `
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } }) + "\\n");
      } else if (msg.method === "tools/list") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo tool" }] } }) + "\\n");
      }
    }
  });
`;
const echoConfig = {
  mcpServers: {
    fake: { enabled: true, name: "fake", command: process.execPath, args: ["-e", ECHO_SERVER] },
  },
};

/** Ловит warn без подмены типа логгера (в тестах ядра casts под гейтом). */
class WarningLogger extends Logger {
  readonly warnings: string[] = [];
  override warn(message: string): void {
    this.warnings.push(message);
  }
}

/** Реестр, который падает на чтении — проверяет логирование отказа refresh. */
class ThrowingRegistry extends ToolRegistry {
  override getAll(): RegisteredTool[] {
    throw new Error("registry boom");
  }
}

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

  it("DeferredBoot deduplicates run() with the same step name", async () => {
    const boot = new DeferredBoot();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Второй промис никогда не резолвится: если бы он был принят в учёт,
    // `boot.all()`/`await first` завис бы вместе с ним.
    const never = new Promise<void>(() => {});
    const first = boot.run("dup", gate);
    const second = boot.run("dup", never);

    expect(second).toBe(first);
    expect(boot.snapshot()).toHaveLength(1);
    release?.();
    await first;
    expect(boot.pendingNames()).toEqual([]);
  });

  it("MCP initialize registers configs but does not wait for tool discovery", async () => {
    const logger = new Logger("error");
    // Сервер не отвечает на initialize: discovery упирается в config.timeout,
    // но initialize должен вернуться до его резолва.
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
    expect(mcp.getToolDefinitions().some((tool) => tool.name.includes("connect"))).toBe(true);
    await discovery;
  });

  it("subscribeMcpDiscovery refreshes tools and the very same prompt block", async () => {
    const logger = new Logger("error");
    const boot = new DeferredBoot();
    const registry = new ToolRegistry();
    const mcp = new MCPModule(echoConfig as never, logger.child("mcp"));
    await mcp.initialize();
    registerOwnedTools(
      registry,
      mcp.getToolDefinitions().map((tool) => ({ tool, owner: "mcp" })),
    );
    const block: PromptBlock = { ...buildMcpPromptBlock(["fake"], [])!, source: "mcp" };
    const blocks = [block];
    expect(block.content).toContain("not yet connected");

    subscribeMcpDiscovery({
      mcp,
      toolRegistry: registry,
      promptBlocks: blocks,
      deferred: boot,
      logger,
    });
    await boot.all();

    expect(registry.list()).toContain("mcp__fake__echo");
    expect(registry.list()).not.toContain("mcp__fake__connect");
    expect(blocks[0]).toBe(block); // именно тот объект, что у агента в deps.promptBlocks
    expect(block.content).toContain("mcp__fake__echo");
    expect(block.content).not.toContain("not yet connected");
  });

  it("subscribeMcpDiscovery logs a failure instead of rejecting unhandled", async () => {
    const spyLogger = new WarningLogger("error");
    const boot = new DeferredBoot();
    const brokenRegistry = new ThrowingRegistry();
    const mcp = new MCPModule(echoConfig as never, spyLogger);
    await mcp.initialize();

    subscribeMcpDiscovery({
      mcp,
      toolRegistry: brokenRegistry,
      promptBlocks: [],
      deferred: boot,
      logger: spyLogger,
    });
    await boot.all();

    expect(spyLogger.warnings.some((message) => message.includes("registry boom"))).toBe(true);
  });

  it("refreshes the already-collected MCP prompt block after discovery", async () => {
    const logger = new Logger("error");
    const mcp = new MCPModule(echoConfig as never, logger.child("mcp"));
    const block: PromptBlock = { ...buildMcpPromptBlock(["fake"], [])!, source: "mcp" };
    const blocks = [block];

    await mcp.initialize();
    await mcp.getDiscoveryPromise();
    refreshMcpPromptBlock(mcp, blocks);

    expect(block.content).toContain("mcp__fake__echo");
    expect(block.content).not.toContain("not yet connected");
    expect(block.estimatedTokens).toBeGreaterThan(0);
  });

  it("marks the MCP prompt block degraded when every server fails", async () => {
    const logger = new Logger("error");
    const mcp = new MCPModule(
      {
        mcpServers: {
          dead: {
            enabled: true,
            name: "dead",
            command: process.execPath,
            args: ["-e", "setTimeout(() => {}, 2000)"],
            timeout: 100,
          },
        },
      } as never,
      logger.child("mcp"),
    );
    const block: PromptBlock = { ...buildMcpPromptBlock(["dead"], [])!, source: "mcp" };

    await mcp.initialize();
    await mcp.getDiscoveryPromise();
    refreshMcpPromptBlock(mcp, [block]);

    expect(block.content).not.toContain("not yet connected");
    expect(block.degraded?.reason).toMatch(/discovery failed/);
  });
});
