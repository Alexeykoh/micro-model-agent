// W3: a UI action click reaches only the owning plugin, is single-flight per
// block, bounded by a timeout, and reports honest HTTP codes.
import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleUiActionPost, type UiActionState } from "../src/modules/webui/ui-action-api";
import type { WebPluginManager } from "../src/modules/webui/state-contracts";
import type { UiBlock } from "../src/modules/types";

const block: UiBlock = {
  schema: 1,
  id: "ub_1",
  sessionId: "S",
  plugin: "demo",
  anchor: "feed",
  node: { kind: "text", text: "x" },
  ts: 1,
};

function makeReq(body: unknown): IncomingMessage {
  const stream = Readable.from([Buffer.from(JSON.stringify(body))]);
  return Object.assign(stream, { method: "POST", url: "/api/ui/action" }) as unknown as IncomingMessage;
}

function makeRes(): { res: ServerResponse; result: { status: number; body: unknown } } {
  const result = { status: 0, body: null as unknown };
  const res = {
    headersSent: false,
    writeHead(status: number) {
      result.status = status;
      this.headersSent = true;
      return this;
    },
    end(payload?: string) {
      result.body = payload ? JSON.parse(payload) : null;
    },
  };
  return { res: res as unknown as ServerResponse, result };
}

function makeState(run?: () => Promise<"ok" | "no_plugin" | "no_handler">): UiActionState {
  const plugins = {
    runOnWebAction: run ?? (async () => "ok" as const),
  } as unknown as WebPluginManager;
  return {
    uiBlocks: new Map([[block.id, block]]),
    uiActionsInFlight: new Set<string>(),
    plugins,
    sessionManager: {
      list: () => [],
      get: () => ({ id: "S" }) as never,
      getActive: () => "S",
      setActive: () => {},
      delete: () => {},
      getWithStatus: () => ({ status: "ok", value: { id: "S" } }) as never,
    } as unknown as UiActionState["sessionManager"],
    workspace: "E:/ws",
    logger: { logSilent: () => {} } as unknown as UiActionState["logger"],
    maxBodyBytes: 4096,
  };
}

const body = { sessionId: "S", blockId: "ub_1", actionId: "go" };

describe("POST /api/ui/action", () => {
  it("calls the owning plugin and returns ok", async () => {
    let seen: unknown;
    const state = makeState(async () => {
      seen = true;
      return "ok";
    });
    const { res, result } = makeRes();
    await handleUiActionPost(makeReq(body), res, state);
    expect(result.status).toBe(200);
    expect(seen).toBe(true);
    expect(state.uiActionsInFlight.size).toBe(0);
  });

  it("rejects a second click while the first is in flight", async () => {
    const state = makeState();
    state.uiActionsInFlight.add("ub_1");
    const { res, result } = makeRes();
    await handleUiActionPost(makeReq(body), res, state);
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "action_in_flight" });
  });

  it("returns 404 for an unknown block or a foreign session", async () => {
    const unknown = makeRes();
    await handleUiActionPost(makeReq({ ...body, blockId: "nope" }), unknown.res, makeState());
    expect(unknown.result.status).toBe(404);

    const foreign = makeRes();
    await handleUiActionPost(makeReq({ ...body, sessionId: "other" }), foreign.res, makeState());
    expect(foreign.result.status).toBe(404);
    expect(foreign.result.body).toEqual({ error: "block_not_found" });
  });

  it("maps missing plugin/handler to honest codes", async () => {
    const noPlugin = makeRes();
    await handleUiActionPost(makeReq(body), noPlugin.res, makeState(async () => "no_plugin"));
    expect(noPlugin.result.status).toBe(404);

    const noHandler = makeRes();
    await handleUiActionPost(makeReq(body), noHandler.res, makeState(async () => "no_handler"));
    expect(noHandler.result.status).toBe(409);
  });

  it("times out a slow plugin and clears the in-flight guard", async () => {
    const state = makeState(() => new Promise(() => {}));
    const { res, result } = makeRes();
    await handleUiActionPost(makeReq(body), res, state, 20);
    expect(result.status).toBe(504);
    expect(result.body).toEqual({ error: "action_timeout" });
    expect(state.uiActionsInFlight.size).toBe(0);
  });

  it("turns a thrown handler into 500 without touching the turn", async () => {
    const state = makeState(async () => {
      throw new Error("boom");
    });
    const { res, result } = makeRes();
    await handleUiActionPost(makeReq(body), res, state);
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "action_failed" });
  });

  it("rejects malformed bodies and missing plugin managers", async () => {
    const bad = makeRes();
    await handleUiActionPost(makeReq({ blockId: "ub_1" }), bad.res, makeState());
    expect(bad.result.status).toBe(400);

    const state = makeState();
    state.plugins = undefined;
    const noPlugins = makeRes();
    await handleUiActionPost(makeReq(body), noPlugins.res, state);
    expect(noPlugins.result.status).toBe(503);
  });
});
