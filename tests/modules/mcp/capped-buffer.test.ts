import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { CappedBuffer, MCP_MAX_BUFFER_BYTES } from "../../../src/modules/mcp/capped-buffer";
import { StdioTransport } from "../../../src/modules/mcp/stdio-transport";
import type { MCPServerConfig } from "../../../src/modules/mcp/registry";
import { defaultOutputBus } from "../../../src/output";

describe("CappedBuffer: потолок неразобранного хвоста", () => {
  it("отдаёт завершённые строки, оставляя частичную", () => {
    const buf = new CappedBuffer();
    expect(buf.append('{"a":1}\n{"b":')).toEqual(['{"a":1}']);
    expect(buf.append('2}\n')).toEqual(['{"b":2}']);
    expect(buf.length).toBe(0);
  });

  it("overflow при потоке без разделителя", () => {
    const buf = new CappedBuffer(16);
    buf.append("x".repeat(10));
    expect(buf.overflow).toBe(false);
    buf.append("y".repeat(10));
    expect(buf.overflow).toBe(true);
    buf.reset();
    expect(buf.overflow).toBe(false);
    expect(buf.length).toBe(0);
  });

  it("дефолтный потолок — 2 MiB", () => {
    expect(MCP_MAX_BUFFER_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe("StdioTransport: cap буфера", () => {
  it("поток без разделителя отклоняет запрос и пишет диагностику", async () => {
    const transport = new StdioTransport({ name: "x", command: "x" } as MCPServerConfig);
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stdin: { write: () => void };
    };
    proc.stdout = new EventEmitter();
    proc.stdin = { write: () => {} };
    (transport as unknown as { process: unknown }).process = proc;
    (transport as unknown as { connected: boolean }).connected = true;

    const events: string[] = [];
    const off = defaultOutputBus.subscribe((ev) => events.push(ev.text));
    try {
      const pending = transport.request("tools/call", undefined, 5_000);
      proc.stdout.emit("data", Buffer.from("x".repeat(MCP_MAX_BUFFER_BYTES + 1)));
      await expect(pending).rejects.toThrow(/exceeded/);
    } finally {
      off();
    }
    expect(events.some((t) => t.includes("stdio buffer exceeded"))).toBe(true);
  });
});
