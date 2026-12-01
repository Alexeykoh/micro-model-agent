/**
 * INV-15: висящий вопрос снят по TTL — это деградация доставки, а не «агент
 * передумал». Сигнал обязан быть в `session.jsonl`, а клиент — получить одну
 * видимую строку через `t()`, иначе задача молча идёт дальше без ответа.
 */
import { get } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentResult } from "../../src/core/types";
import type { PromptIO } from "../../src/tools/prompt-io";
import { startAgentService } from "../../src/modules/service/module";
import { SessionStore, type SessionLogEntry } from "../../src/modules/session";
import { t } from "../../src/i18n/index";
import { cleanupServiceDir, firstSessionId, makeServiceDeps, tempServiceDir } from "./harness";
import { httpJson } from "./http-client";

let dir: string;
let stop: (() => void) | undefined;

/** Агент спрашивает текст и продолжает с пустым ответом после TTL. */
function askingAgent() {
  let io: PromptIO | undefined;
  return {
    async run(): Promise<AgentResult> {
      const answer = await io!.askText("Name?");
      return { success: true, text: `answer:${answer}`, iterationCount: 1 };
    },
    setPromptIO(value: PromptIO) {
      io = value;
    },
    shutdown() {},
  };
}

function openSse(url: string): { text: () => string; close: () => void } {
  let buf = "";
  const request = get(url, (res) => {
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      buf += chunk;
    });
  });
  return { text: () => buf, close: () => request.destroy() };
}

function parseEvent(text: string, type: string): Record<string, unknown> | null {
  for (const block of text.split("\n\n")) {
    const header = /(^|\n)event: (.+)\n/.exec(block);
    if (header && header[2].trim() === type) {
      const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
      if (dataLine) return JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
    }
  }
  return null;
}

async function waitFor<T>(fn: () => T | null, ms = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  dir = tempServiceDir();
});
afterEach(() => {
  stop?.();
  stop = undefined;
  cleanupServiceDir(dir);
});

describe("question expiry signal", () => {
  it("logs delivery_degraded and tells the client the question expired", async () => {
    const deps = makeServiceDeps({ dir, agent: askingAgent(), questionTtlMs: 30 });
    const svc = startAgentService(deps);
    stop = svc.stop;
    const url = await svc.url;
    const sid = await firstSessionId(url);

    const sse = openSse(`${url}/v1/sessions/${sid}/events`);
    try {
      await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
        method: "POST",
        json: { input: "hi", mode: "interactive" },
      });
      await waitFor(() => parseEvent(sse.text(), "question"));

      const store = new SessionStore(dir);
      const entry = await waitForLog(store, sid);
      expect(entry.operation).toBe("service.question.expire");
      expect(entry.errorKind).toBe("degraded");
      expect(entry.cause).toContain("expired");

      const visible = await waitFor(() => parseEvent(sse.text(), "error"));
      expect((visible.data as { message: string }).message).toBe(t("service.question_expired"));
    } finally {
      sse.close();
    }
  });
});

async function waitForLog(store: SessionStore, sid: string): Promise<SessionLogEntry> {
  return waitFor(() => store.loadSessionLog(sid).find((e) => e.type === "delivery_degraded") ?? null);
}
