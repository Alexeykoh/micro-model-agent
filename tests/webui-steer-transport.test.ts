// Steering transport coverage: `GET /api/steer` reconnect snapshot, the SSE
// `add` event that feeds it, and client-side upsert dedup when an `add` is
// replayed after reconnect.
import { describe, it, expect } from "vitest";
import type { ServerResponse } from "node:http";
import { createWebUiState } from "../src/modules/webui/state";
import { doFetch, postJson, withServer } from "./helpers/webui-server";
import { setupHappyDom } from "./helpers/happy-dom";

/** Minimal SSE client: `broadcast` only calls `write`/`end`. */
function fakeClient(chunks: string[]): ServerResponse {
  return {
    write: (chunk: string) => {
      chunks.push(chunk);
      return true;
    },
    end: () => {},
  } as unknown as ServerResponse;
}

/** Session + stub runner (a turn hangs until the test ends). */
function withRunner(s: ReturnType<typeof createWebUiState>): void {
  s.sessionManager = {
    list: () => [],
    get: (id: string) => (id === "A" ? { id } : null) as never,
    getActive: () => "A",
    setActive: () => {},
    delete: () => {},
  };
  s.pool.setFactory(
    (id: string) =>
      ({
        sessionId: id,
        agent: { run: () => new Promise(() => {}), shutdown: () => {} },
        contextManager: { addPendingImage: () => {} },
        execModule: { getActivePlan: () => null },
      }) as never,
  );
}

function steerEvents(chunks: string[]): Array<Record<string, unknown>> {
  return chunks
    .filter((c) => c.includes("event: steer"))
    .map((c) => JSON.parse(c.slice(c.indexOf("data: ") + 6, c.indexOf("\n\n"))) as Record<string, unknown>);
}

describe("steer transport", () => {
  it("GET /api/steer returns the pending item with the ids carried by SSE", async () => {
    const s = createWebUiState();
    s.minPostIntervalMs = 0;
    withRunner(s);
    s.pool.reserve("A");
    const chunks: string[] = [];
    s.clients.add(fakeClient(chunks));
    let steerId = "";

    await withServer(s, async (base) => {
      const posted = await postJson(base, "/api/message", {
        text: "take the left road",
        sessionId: "A",
        display: "steer",
        clientId: "c1",
      });
      expect(posted.status).toBe(202);
      expect(posted.json).toMatchObject({ ok: true, steered: true });
      steerId = String(posted.json.id);

      const snap = await doFetch(`${base}/api/steer?sessionId=A`);
      expect(snap.status).toBe(200);
      const body = (await snap.json()) as { ok?: boolean; items?: Array<Record<string, unknown>> };
      expect(body.ok).toBe(true);
      expect(body.items).toHaveLength(1);
      // Same id/clientId as the SSE event: the client can dedup a replay.
      expect(body.items?.[0]).toMatchObject({
        id: steerId,
        clientId: "c1",
        sessionId: "A",
        text: "take the left road",
        images: [],
      });
      const other = await doFetch(`${base}/api/steer?sessionId=B`);
      expect(((await other.json()) as { items: unknown[] }).items).toEqual([]);
    });

    const events = steerEvents(chunks);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "steer",
      action: "add",
      sessionId: "A",
      id: steerId,
      clientId: "c1",
      text: "take the left road",
      images: 0,
    });
  });

  it("dedups a replayed steer add on reconnect and clears the label on consume", async () => {
    const win = setupHappyDom(`<div id="msgs"><div class="feed"></div></div>`);
    const i18n = await import("../src/modules/webui/assets/js/i18n.js");
    i18n.I18N.locale = "en";
    i18n.I18N.dicts = { en: { "web.input.steering": "steering", "web.queue.pending": "queued" } };
    const store = await import("../src/modules/webui/assets/js/store.js");
    const steerSse = await import("../src/modules/webui/assets/js/session/steer-sse.js");
    store.tabs.tabs = [];
    const feed = win.document.querySelector<HTMLElement>(".feed");
    if (!feed) throw new Error("feed missing");
    store.tabs.tabs.push({ id: "A", kind: "session", feed });

    const add = {
      type: "steer",
      ts: 1,
      action: "add",
      sessionId: "A",
      id: "st1",
      clientId: "c1",
      text: "replay me",
      images: 0,
    };
    steerSse.onSteerEvent(add);
    // Reconnect replay: a new server id for the same client message.
    steerSse.onSteerEvent({ ...add, id: "st2" });
    const blocks = () => Array.from(win.document.querySelectorAll<HTMLElement>("[data-steer-id]"));
    expect(blocks()).toHaveLength(1);
    expect(blocks()[0]?.dataset.steerId).toBe("c1");

    const node = blocks()[0];
    if (!node) throw new Error("steer block missing");
    const fallback = { ...add, action: "fallback", queueId: "q1" };
    steerSse.onSteerEvent(fallback);
    steerSse.onSteerEvent(fallback);
    expect(blocks()).toHaveLength(1);
    expect(node.querySelectorAll(".u-steer-chip")).toHaveLength(1);
    expect(node.textContent).toContain("queued");

    // `consume` clears the marker — that is how the next add stops deduping.
    steerSse.onSteerEvent({ ...add, action: "consume" });
    expect(blocks()).toHaveLength(0);
    expect(node.querySelectorAll(".u-steer-chip")).toHaveLength(0);
    expect(node.dataset.steerId).toBeUndefined();
  });
});
