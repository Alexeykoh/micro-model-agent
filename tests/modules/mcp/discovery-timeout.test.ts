import { describe, expect, it } from "vitest";
import { MCPModule } from "../../../src/modules/mcp/module";

/** Fake MCP server: initialize → tools/list over JSON-RPC/NDJSON. */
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
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } }) + "\\n");
        }, 100);
      } else if (msg.method === "tools/list") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo" }] } }) + "\\n");
      }
    }
  });
`;

function configFor(name: string, args: string[]) {
  return {
    mcpServers: {
      [name]: { enabled: true, name, command: process.execPath, args },
    },
  };
}

describe("MCP discovery timeout", () => {
  it("keeps a timed-out server available for on-demand connect", async () => {
    // Сервер стартует, но на initialize не отвечает — discovery упирается в таймаут.
    const mcp = new MCPModule(
      configFor("slow", ["-e", "process.stdin.resume()"]) as never,
      undefined,
      100,
    );

    await mcp.initialize();
    await mcp.getDiscoveryPromise();

    // Таймаут — не жёсткий отказ: сервер не вычеркнут из обслуживания.
    expect(mcp.getFailedServers()).toEqual([]);
    expect(mcp.health().status).toBe("degraded");
    expect(mcp.health().reason).toContain("timed out");
    expect(mcp.getToolDefinitions().map((tool) => tool.name)).toContain("mcp__slow__connect");
    expect(mcp.getSystemPromptBlock()?.content).toContain("not yet connected");
  });

  it("still fails hard on a server that exits during discovery", async () => {
    const mcp = new MCPModule(
      configFor("dead", ["-e", "process.exit(1)"]) as never,
      undefined,
      5000,
    );

    await mcp.initialize();
    await mcp.getDiscoveryPromise();

    expect(mcp.getFailedServers()).toContain("dead");
    expect(mcp.getToolDefinitions().map((tool) => tool.name)).not.toContain("mcp__dead__connect");
  });

  it("discovers a server that answers before the timeout", async () => {
    const mcp = new MCPModule(configFor("fake", ["-e", ECHO_SERVER]) as never, undefined, 2000);

    await mcp.initialize();
    await mcp.getDiscoveryPromise();

    expect(mcp.getFailedServers()).toEqual([]);
    expect(mcp.getToolDefinitions().map((tool) => tool.name)).toContain("mcp__fake__echo");
  });
});
