/**
 * INV-15: push-доставка терминального Job-объекта — оптимизация поверх pull.
 * Её отказ раньше жил только в терминале (`defaultOutputBus`), поэтому
 * `session.jsonl` не отличал «webhook доставлен» от «не доставлен».
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentResult } from "../../src/core/types";
import { startAgentService } from "../../src/modules/service/module";
import { SessionStore } from "../../src/modules/session";
import { cleanupServiceDir, firstSessionId, makeServiceDeps, tempServiceDir } from "./harness";
import { httpJson } from "./http-client";

let dir: string;
let stop: (() => void) | undefined;

function fastAgent(): unknown {
  return {
    async run(): Promise<AgentResult> {
      return { success: true, text: "quick", iterationCount: 1 };
    },
    setPromptIO() {},
    shutdown() {},
  };
}

async function waitForLog(
  load: () => import("../../src/modules/session").SessionLogEntry[],
  predicate: (entry: import("../../src/modules/session").SessionLogEntry) => boolean,
  ms = 3000,
): Promise<import("../../src/modules/session").SessionLogEntry> {
  const start = Date.now();
  for (;;) {
    const found = load().find(predicate);
    if (found) return found;
    if (Date.now() - start > ms) throw new Error("signal did not appear in session.jsonl");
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

describe("webhook delivery signal", () => {
  it("writes delivery_degraded when the callback rejects the job", async () => {
    const webhookFetch = (async () => new Response(null, { status: 400 })) as unknown as typeof fetch;
    const deps = makeServiceDeps({ dir, agent: fastAgent(), webhookFetch });
    const svc = startAgentService(deps);
    stop = svc.stop;
    const url = await svc.url;
    const sid = await firstSessionId(url);

    const res = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: {
        input: "x",
        mode: "job",
        wait: true,
        callbackUrl: "https://callback.test/hook",
      },
    });
    expect(res.json.status).toBe("succeeded");

    const store = new SessionStore(dir);
    const entry = await waitForLog(
      () => store.loadSessionLog(sid),
      (e) => e.type === "delivery_degraded",
    );
    expect(entry.operation).toBe("service.webhook.deliver");
    expect(entry.errorKind).toBe("failed");
    expect(entry.cause).toContain("not delivered");
    expect(entry.cause).toContain("400");
  });
});
