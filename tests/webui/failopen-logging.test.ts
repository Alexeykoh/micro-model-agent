import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { handleIndexPost } from "../../src/modules/webui/chat/actions-api";
import { makeRunAgent } from "../../src/modules/webui/session/run-agent";
import { broadcast } from "../../src/modules/webui/state-sse";
import { installRequestForwarding } from "../../src/modules/webui/session/request-forward";
import { captureRequestSnapshot } from "../../src/llm/request-snapshot";
import type { Forwarder } from "../../src/modules/webui/session/forward";

interface LogEntry {
  level: string;
  msg: string;
  meta?: Record<string, unknown>;
}

function captureLogger(): {
  logger: { logSilent(level: string, msg: string, meta?: Record<string, unknown>): void };
  entries: LogEntry[];
} {
  const entries: LogEntry[] = [];
  return {
    entries,
    logger: {
      logSilent(level, msg, meta) {
        entries.push({ level, msg, ...(meta ? { meta } : {}) });
      },
    },
  };
}

const fakeRes = { writeHead() {}, end() {} } as unknown as ServerResponse;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** INV-15: fire-and-forget/сетевые пути не должны молчать об отказе. */
describe("webui fail-open diagnostics", () => {
  it("logs a rejected index refresh while still answering 202", async () => {
    const capture = captureLogger();
    handleIndexPost(fakeRes, {
      refreshIndex: () => Promise.reject(new Error("walk failed")),
      logger: capture.logger,
    } as never);
    await tick();
    expect(capture.entries[0]).toMatchObject({ level: "warn" });
    expect(capture.entries[0].meta?.operation).toBe("webui.index.refresh");
    expect(capture.entries[0].meta?.cause).toBe("walk failed");
  });

  it("logs a live-usage snapshot failure without failing the turn", async () => {
    const capture = captureLogger();
    const state = {
      logger: capture.logger,
      sessionUsage: {},
      usage: undefined,
      activeSessionId: null,
      agentRunning: false,
      clients: new Set<ServerResponse>(),
    } as never;
    const forwarder = { onTurnEnd() {} } as unknown as Forwarder;
    const agent = {
      run: async () => {
        throw new Error("turn failed");
      },
    } as never;
    const runner = makeRunAgent({
      agent,
      state,
      forwarder,
      ownerSessionId: "ses_log_test",
      contextManager: {
        getSnapshot() {
          throw new Error("snapshot failed");
        },
      },
    });
    await expect(runner.run("hi")).rejects.toThrow("turn failed");
    const log = capture.entries.find((e) => e.meta?.operation === "webui.live_usage");
    expect(log).toBeDefined();
    expect(log?.meta?.cause).toBe("snapshot failed");
  });

  it("logs and drops an SSE client whose socket throws", () => {
    const capture = captureLogger();
    const client = {
      write() {
        throw new Error("EPIPE");
      },
      end() {},
    } as unknown as ServerResponse;
    const state = { clients: new Set([client]), logger: capture.logger };
    broadcast({ type: "state", ts: 1 }, state);
    expect(state.clients.size).toBe(0);
    expect(capture.entries[0].meta?.operation).toBe("webui.sse.write");
    expect(capture.entries[0].meta?.cause).toBe("EPIPE");
  });

  it("logs a failed llm_request journal write, SSE still goes out", () => {
    const capture = captureLogger();
    const clients = new Set<ServerResponse>();
    const off = installRequestForwarding({
      clients,
      logger: capture.logger,
      pool: {
        getRunner() {
          throw new Error("runner gone");
        },
      },
    } as never);
    try {
      captureRequestSnapshot({ messages: [] }, { model: "m", stream: false, sessionId: "s1" });
    } finally {
      off();
    }
    const log = capture.entries.find((e) => e.meta?.operation === "webui.llm_request.persist");
    expect(log).toBeDefined();
    expect(log?.meta?.cause).toBe("runner gone");
  });
});
