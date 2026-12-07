import { describe, expect, it } from "vitest";
import { MCPClient } from "../../../src/modules/mcp/client";
import { MCPModule } from "../../../src/modules/mcp/module";

/** Сервер, который отвечает на initialize с задержкой (холодный старт npx). */
const SLOW_INIT = `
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
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } }) + "\\n");
        }, 250);
      } else if (msg.method === "tools/list") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo" }] } }) + "\\n");
      }
    }
  });
`;

function configFor(name: string, timeout: number) {
  return {
    mcpServers: {
      [name]: { enabled: true, name, command: process.execPath, args: ["-e", SLOW_INIT], timeout },
    },
  };
}

describe("MCP initialize timeout", () => {
  it("uses the configured timeout instead of a hardcoded 10 s", async () => {
    const client = new MCPClient(configFor("slow", 60).mcpServers.slow as never);
    try {
      await expect(client.connect()).rejects.toThrow("MCP initialize timeout");
    } finally {
      await client.disconnect();
    }
  });

  it("keeps a server available on-demand when the handshake times out", async () => {
    const mcp = new MCPModule(configFor("slow", 60) as never, undefined, 2000);

    await mcp.initialize();
    await mcp.getDiscoveryPromise();

    // Таймаут handshake — мягкий отказ, а не смерть сервера на всю сессию.
    expect(mcp.getFailedServers()).toEqual([]);
    expect(mcp.health().status).toBe("degraded");
    expect(mcp.health().reason).toContain("timed out");
    expect(mcp.getToolDefinitions().map((tool) => tool.name)).toContain("mcp__slow__connect");
  });
});
