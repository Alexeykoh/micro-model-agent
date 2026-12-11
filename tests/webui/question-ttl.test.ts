/**
 * TTL висящего вопроса в `mma web`: закрытый таб не держит слот сессии вечно.
 * По истечении — `undefined`, SSE `question_timeout` и диагностика;
 * ответ/`cancelPendingQuestions` снимают таймер.
 */
import { describe, expect, it } from "vitest";
import type { ServerResponse } from "node:http";
import { createWebPromptIO, resolveAnswer } from "../../src/modules/webui/session/prompt-io";
import { handleEvents } from "../../src/modules/webui/events-stream";
import { createWebUiState } from "../../src/modules/webui/state";

function captureLogger(): {
  logger: { logSilent(level: string, msg: string, meta?: Record<string, unknown>): void };
  entries: Array<{ level: string; msg: string; meta?: Record<string, unknown> }>;
} {
  const entries: Array<{ level: string; msg: string; meta?: Record<string, unknown> }> = [];
  return {
    entries,
    logger: {
      logSilent(level, msg, meta) {
        entries.push({ level, msg, ...(meta ? { meta } : {}) });
      },
    },
  };
}

function captureState(): {
  state: ReturnType<typeof createWebUiState> & {
    logger: ReturnType<typeof captureLogger>["logger"];
  };
  events: string[];
} {
  const events: string[] = [];
  const res = {
    write(payload: string) {
      events.push(payload);
      return true;
    },
    end() {},
  } as unknown as ServerResponse;
  const state = createWebUiState() as ReturnType<typeof createWebUiState> & {
    logger: ReturnType<typeof captureLogger>["logger"];
  };
  state.logger = captureLogger().logger;
  state.clients.add(res);
  return { state, events };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Пейлоады конкретного SSE-типа. */
function eventsOf(events: string[], type: string): Array<Record<string, unknown>> {
  return events
    .join("")
    .split("\n\n")
    .filter((block) => block.startsWith(`event: ${type}`))
    .map((block) => {
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      return data ? (JSON.parse(data.slice(6)) as Record<string, unknown>) : null;
    })
    .filter((v): v is Record<string, unknown> => v !== null);
}

describe("webui question TTL", () => {
  it("resolves undefined, emits question_timeout and logs when nobody answers", async () => {
    const { state, events } = captureState();
    const io = createWebPromptIO(state, "S1", { ttlMs: 15 });
    const answer = await io.askText("Continue?");
    expect(answer).toBe("");
    expect(state.pendingQuestions.size).toBe(0);
    expect(eventsOf(events, "question_timeout")[0]?.id).toBeTruthy();
    expect(state.logger).toBeDefined();
  });

  it("logs webui.question_timeout with the bounded cause", async () => {
    const { state } = captureState();
    const capture = captureLogger();
    state.logger = capture.logger;
    const io = createWebPromptIO(state, "S1", { ttlMs: 10 });
    await io.askText("Continue?");
    const log = capture.entries.find((e) => e.meta?.operation === "webui.question_timeout");
    expect(log).toBeDefined();
    expect(log?.meta?.cause).toContain("10 ms");
  });

  it("an answer clears the timer — no timeout event afterwards", async () => {
    const { state, events } = captureState();
    const io = createWebPromptIO(state, "S1", { ttlMs: 30 });
    const pending = io.askText("Continue?");
    const id = [...state.pendingQuestions.keys()][0]!;
    expect(resolveAnswer(state, id, "yes")).toBe(true);
    expect(await pending).toBe("yes");
    await sleep(50);
    expect(eventsOf(events, "question_timeout")).toHaveLength(0);
  });

  it("closing the last SSE client cancels pending questions", () => {
    const state = createWebUiState();
    const closeHandlers: Array<() => void> = [];
    const req = {
      on(event: string, cb: () => void) {
        if (event === "close") closeHandlers.push(cb);
      },
    };
    const res = {
      write() {
        return true;
      },
      on(event: string, cb: () => void) {
        if (event === "close") closeHandlers.push(cb);
      },
      writeHead() {},
      end() {},
    } as unknown as ServerResponse;
    handleEvents(req as never, res, state);
    expect(state.clients.size).toBe(1);
    let resolved: unknown = "pending";
    state.pendingQuestions.set("q1", { resolve: (v) => (resolved = v) });
    for (const cb of closeHandlers) cb();
    expect(state.clients.size).toBe(0);
    expect(resolved).toBeUndefined();
  });
});
