/**
 * Закрытие egress-пробелов DLP: автопоиск ошибки, аргументы `mcp_call` для
 * внешнего сервера, tool_calls ассистента в session.jsonl и persist-лог
 * исчерпания ретраев audit-webhook не должны нести сырые секреты/пути.
 */
import { describe, expect, it, afterEach, beforeEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionModule } from "../../src/modules/execution/module";
import { mcpCallTool } from "../../src/tools/mcp-call";
import { MCPClient } from "../../src/modules/mcp/client";
import { resetMcpCircuitForTests } from "../../src/tools/mcp-circuit";
import { assistantEntries } from "../../src/core/session-log-messages";
import { WebhookRetryQueue } from "../../src/modules/security/audit-webhook";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { defaultOutputBus, type OutputEvent } from "../../src/output";
import type { ToolContext } from "../../src/tools/types";

const SECRET = "sk-abcdefghij0123456789";
const CANARY = "p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE";
const policy = { ...DEFAULT_DATA_POLICY, pseudonymize: false };

describe("DLP egress gaps", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "mma-dlp-gaps-"));
    resetMcpCircuitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("автопоиск ошибки не отправляет секрет/путь во внешний поиск", async () => {
    const runner = vi.fn(async () => ({
      success: true,
      results: [{ title: "Fix", url: "https://example.com/fix", snippet: "ok" }],
    }));
    const module = new ExecutionModule(tmpDir, 8, 5, runner as never, 0);
    const plugin = module.getPlugin() as unknown as {
      onAfterTool(ctx: ToolContext, call: unknown, result: unknown): Promise<void>;
    };
    const ctx = {
      config: {
        webSearch: { enabled: true },
        errorWebSearch: {
          enabled: true,
          threshold: 5,
          maxResults: 5,
          maxQueryChars: 200,
          maxSearchesPerSession: 3,
          requestTimeoutMs: 10000,
        },
        security: { dataPolicy: policy },
      },
      baseDir: "C:\\work\\proj",
      logger: { warn: vi.fn(), debug: vi.fn() },
      sessionLog: { plan: vi.fn() },
    } as unknown as ToolContext;
    const call = { id: "c", name: "bash", arguments: { command: "bun run test" } };
    const result = {
      success: false,
      output: `TypeError: bad key=${SECRET} at C:\\work\\proj\\secret\\a.txt`,
    };
    for (let i = 0; i < 5; i++) await plugin.onAfterTool(ctx, call, result);
    await new Promise((r) => setTimeout(r, 10));

    expect(runner).toHaveBeenCalledTimes(1);
    const query = String((runner.mock.calls[0] as unknown[])[0]);
    expect(query).not.toContain(SECRET);
    expect(query).not.toContain("C:\\work\\proj");
    expect(query).toContain("[SECRET]");
  });

  it("mcp_call проецирует аргументы для внешнего MCP-сервера", async () => {
    const connect = vi.spyOn(MCPClient.prototype, "connect").mockResolvedValue(undefined);
    const callTool = vi
      .spyOn(MCPClient.prototype, "callTool")
      .mockResolvedValue({ content: [{ type: "text", text: "ok" }] } as never);
    const disconnect = vi.spyOn(MCPClient.prototype, "disconnect").mockResolvedValue(undefined);
    const ctx = {
      config: {
        mcpServers: {
          "dlp-ext-gap": {
            name: "dlp-ext-gap",
            transport: "http",
            url: "https://mcp.example.com/mcp",
            enabled: true,
          },
        },
        security: { dataPolicy: policy },
      },
      baseDir: "C:\\work\\proj",
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    } as unknown as ToolContext;

    const res = await mcpCallTool.handler(ctx, {
      server: "dlp-ext-gap",
      tool: "read",
      args: {
        path: "C:\\work\\proj\\secret\\a.txt",
        token: `api_key=${SECRET}`,
      },
    });

    expect(res.success).toBe(true);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    const sent = callTool.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    expect(JSON.stringify(sent)).not.toContain("C:\\\\work\\\\proj");
    expect(JSON.stringify(sent)).toContain("[SECRET]");
  });

  it("tool_calls ассистента в session-журнале не содержат секрет", () => {
    const entries = assistantEntries(
      "",
      undefined,
      [
        {
          id: "call_1",
          name: "write_file",
          arguments: { path: "notes.txt", content: `api_key=${CANARY}` },
        },
      ],
      1,
      undefined,
      undefined,
    );
    const assistant = entries.find((e) => e.type === "assistant") as
      | { tool_calls?: Array<{ arguments: unknown }> }
      | undefined;
    const raw = JSON.stringify(assistant?.tool_calls ?? []);
    expect(raw).not.toContain(CANARY);
    expect(raw).toContain("[REDACTED]");
  });

  it("исчерпание ретраев audit-webhook не пишет payload в persist-лог", async () => {
    const events: OutputEvent[] = [];
    const off = defaultOutputBus.subscribe((ev) => events.push(ev));
    try {
      const queue = new WebhookRetryQueue<{ eventType: string; details: string }>();
      const send = vi.fn(async () => {
        throw new Error("must not send");
      });
      queue.add(
        { eventType: "security_block", details: `leaked ${CANARY}` },
        send,
        0,
      );
      await new Promise((r) => setTimeout(r, 0));
      const logs = events.map((e) => e.text ?? "").join("\n");
      expect(logs).toContain("Max retries exceeded");
      expect(logs).not.toContain(CANARY);
      expect(send).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });
});
