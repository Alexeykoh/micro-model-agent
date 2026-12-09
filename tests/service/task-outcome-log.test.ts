// Guard INV-SR-4/5/6: старт и терминальный исход задачи — отдельные
// service_task; терминальный пишется ровно один раз со status и duration.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentResult } from "../../src/core/types";
import { startAgentService } from "../../src/modules/service/module";
import { httpJson } from "./http-client";
import {
  cleanupServiceDir,
  firstSessionId,
  makeServiceDeps,
  tempServiceDir,
  waitTaskStatus,
} from "./harness";

let dir: string;
let stop: (() => void) | undefined;

beforeEach(() => {
  dir = tempServiceDir();
});
afterEach(() => {
  stop?.();
  stop = undefined;
  cleanupServiceDir(dir);
});

function tasksInLog(sessionId: string): Array<Record<string, unknown>> {
  return readFileSync(join(dir, sessionId, "session.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.type === "service_task");
}

async function boot(agent: unknown): Promise<{ url: string; sid: string }> {
  const svc = startAgentService(makeServiceDeps({ dir, agent }));
  stop = svc.stop;
  const url = await svc.url;
  return { url, sid: await firstSessionId(url) };
}

const fastAgent = {
  async run(): Promise<AgentResult> {
    return { success: true, text: "ok", iterationCount: 1 };
  },
  shutdown() {},
};

describe("terminal service_task", () => {
  it("успех: старт без status + один terminal succeeded с duration", async () => {
    const { url, sid } = await boot(fastAgent);
    const res = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job", wait: true },
    });
    expect(res.status).toBe(200);

    const taskId = res.json.jobId as string;
    const entries = tasksInLog(sid).filter((e) => e.jobId === taskId);
    const start = entries.filter((e) => e.status === undefined);
    const terminal = entries.filter((e) => e.status !== undefined);
    expect(start).toHaveLength(1);
    expect(terminal).toHaveLength(1);
    expect(terminal[0]!.status).toBe("succeeded");
    expect(typeof terminal[0]!.duration).toBe("number");
    expect(String(terminal[0]!.content)).toContain("status=succeeded");
  });

  it("провал: один terminal failed с типом ошибки", async () => {
    const failed = {
      async run(): Promise<AgentResult> {
        return { success: false, text: "", iterationCount: 1, error: "boom" };
      },
      shutdown() {},
    };
    const { url, sid } = await boot(failed);
    const res = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job", wait: true },
    });
    const taskId = res.json.jobId as string;
    const terminal = tasksInLog(sid).filter(
      (e) => e.jobId === taskId && e.status !== undefined,
    );
    expect(terminal).toHaveLength(1);
    expect(terminal[0]!.status).toBe("failed");
    expect(String(terminal[0]!.content)).toContain("error=");
  });

  it("отмена: один terminal cancelled", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = {
      async run(): Promise<AgentResult> {
        await gate;
        return { success: true, text: "late", iterationCount: 1 };
      },
      shutdown() {
        release();
      },
    };
    const { url, sid } = await boot(slow);
    const submitted = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job" },
    });
    const taskId = submitted.json.jobId as string;
    await waitTaskStatus(url, taskId, "running");

    const cancelled = await httpJson(`${url}/v1/tasks/${taskId}/cancel`, { method: "POST" });
    expect(cancelled.status).toBe(202);
    await waitTaskStatus(url, taskId, "cancelled");

    const terminal = tasksInLog(sid).filter(
      (e) => e.jobId === taskId && e.status !== undefined,
    );
    expect(terminal).toHaveLength(1);
    expect(terminal[0]!.status).toBe("cancelled");
  });
});
