/**
 * Капы тела: общий лимит снижен против OOM; одновременные большие чтения
 * ограничены семафором, перегрузка — `429` (а не рост буферов).
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  BodyOverloadedError,
  DEFAULT_MAX_BODY_BYTES,
  MAX_BODY_BYTES,
  MAX_CONCURRENT_BODY_READS,
  inFlightBodyReads,
  releaseBodySlot,
  resetBodyReadsForTests,
  tryAcquireBodySlot,
} from "../../src/runtime/http-body";
import { requestError } from "../../src/modules/webui/util";

describe("body caps", () => {
  beforeEach(() => resetBodyReadsForTests());
  afterEach(() => resetBodyReadsForTests());

  it("hard cap is far below the old 768 MB", () => {
    expect(MAX_BODY_BYTES).toBeLessThanOrEqual(128 * 1024 * 1024);
    expect(DEFAULT_MAX_BODY_BYTES).toBe(1024 * 1024);
  });

  it("limits concurrent large body reads and frees slots", () => {
    for (let i = 0; i < MAX_CONCURRENT_BODY_READS; i++) {
      expect(tryAcquireBodySlot()).toBe(true);
    }
    expect(tryAcquireBodySlot()).toBe(false);
    expect(inFlightBodyReads()).toBe(MAX_CONCURRENT_BODY_READS);
    releaseBodySlot();
    expect(tryAcquireBodySlot()).toBe(true);
  });

  it("maps overload to 429 too_busy", () => {
    let status = 0;
    let body = "";
    const res = {
      writeHead(code: number) {
        status = code;
      },
      end(payload: string) {
        body = payload;
      },
    } as unknown as ServerResponse;
    const req = { resume() {} } as unknown as IncomingMessage;
    requestError(req, res, new BodyOverloadedError());
    expect(status).toBe(429);
    expect(JSON.parse(body)).toEqual({ error: "too_busy" });
  });
});
