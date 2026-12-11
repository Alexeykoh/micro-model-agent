/**
 * MCP HTTP/SSE-транспорты ходят через `fetchOutbound`: loopback/приватный
 * адрес без `security.network.allowLoopback` блокируется до сетевого вызова.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HttpTransport } from "../src/modules/mcp/http-transport";

let server: Server | null = null;

async function fakeMcp(): Promise<string> {
  server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { tools: [{ name: "echo", description: "Echo" }] },
      }),
    );
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return `http://127.0.0.1:${port}/mcp`;
}

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe("MCP transport network policy", () => {
  it("blocks a loopback MCP server by default", async () => {
    const url = await fakeMcp();
    const transport = new HttpTransport({ name: "local", transport: "http", url });
    await expect(transport.listTools()).rejects.toThrow(/outbound blocked/);
  });

  it("allows loopback when security.network.allowLoopback is set", async () => {
    const url = await fakeMcp();
    const transport = new HttpTransport({
      name: "local",
      transport: "http",
      url,
      network: { enabled: false, allowLoopback: true },
    });
    const tools = await transport.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
  });
});
