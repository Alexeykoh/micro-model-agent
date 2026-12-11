/**
 * INV-15: fire-and-forget `pushState`/`finishTurn` не должны молчать об отказе.
 */
import { describe, expect, it } from "vitest";
import type { ServerResponse } from "node:http";
import { pushState } from "../../src/modules/webui/session/session-status";
import { finishTurn } from "../../src/modules/webui/session/turns";

interface Entry {
  level: string;
  msg: string;
  meta?: Record<string, unknown>;
}

function captureLogger(): { logger: { logSilent(level: string, msg: string, meta?: Record<string, unknown>): void }; entries: Entry[] } {
  const entries: Entry[] = [];
  return {
    entries,
    logger: {
      logSilent(level, msg, meta) {
        entries.push({ level, msg, ...(meta ? { meta } : {}) });
      },
    },
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function baseState(logger: ReturnType<typeof captureLogger>["logger"]) {
  return {
    busy: false,
    agentRunning: false,
    activeSessionId: "S1",
    logger,
    clients: new Set<ServerResponse>(),
    pendingQuestions: new Map(),
    pool: {
      busyIds: () => [] as string[],
      totalQueued: () => 0,
      queuedCounts: () => ({}),
      queuedIdsBySession: () => ({}),
      getRunner: () => undefined,
      forceRelease: () => {},
      anyBusy: () => false,
      shift: () => null,
    },
    bridge: { getState: () => ({ busy: false }) },
  };
}

describe("webui state push diagnostics", () => {
  it("logs a rejected async getState", async () => {
    const capture = captureLogger();
    const s = baseState(capture.logger) as never as Record<string, unknown>;
    (s as { bridge: unknown }).bridge = { getState: () => Promise.reject(new Error("state boom")) };
    pushState(s as never, "S1");
    await tick();
    const log = capture.entries.find((e) => e.meta?.operation === "webui.state.push");
    expect(log).toBeDefined();
    expect(log?.meta?.cause).toBe("state boom");
  });

  it("logs a rejected provider capability reprobe in finishTurn", async () => {
    const capture = captureLogger();
    const s = baseState(capture.logger) as unknown as Record<string, unknown>;
    (s as { providerReasoning: unknown }).providerReasoning = () => ({ needsReprobe: true });
    (s as { refreshProviderCapabilities: unknown }).refreshProviderCapabilities = () =>
      Promise.reject(new Error("probe down"));
    finishTurn(s as never, "S1");
    await tick();
    const log = capture.entries.find((e) => e.meta?.operation === "webui.provider_reprobe");
    expect(log).toBeDefined();
    expect(log?.meta?.cause).toBe("probe down");
  });
});
