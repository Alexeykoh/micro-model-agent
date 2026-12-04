// DTR1CE contract: `display` on POST /api/message, the queue snapshot endpoint
// and the `queue` SSE event on add/edit/start/cancel.
import { describe, it, expect } from "vitest";
import type { ServerResponse } from "node:http";
import { createWebUiState } from "../src/modules/webui/state";
import { parseMessageBody } from "../src/modules/webui/util";
import { RunPool } from "../src/runtime/run-pool/run-pool";
import { withServer, doFetch, postJson } from "./helpers/webui-server";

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

/** Session + stub runner factory (a turn hangs until the test ends). */
function withRunner(s: ReturnType<typeof createWebUiState>, ids: string[] = ["A"]): void {
  const alive = new Set(ids);
  s.sessionManager = {
    list: () => [],
    get: (id: string) => (alive.has(id) ? { id } : null) as never,
    getActive: () => ids[0] ?? null,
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

function queueEvents(chunks: string[]): Array<Record<string, unknown>> {
  return chunks
    .filter((c) => c.includes("event: queue"))
    .map((c) => JSON.parse(c.slice(c.indexOf("data: ") + 6, c.indexOf("\n\n"))) as Record<string, unknown>);
}

describe("queue display contract", () => {
  it("keeps display:'strip' on the queued message and echoes it back", async () => {
    const s = createWebUiState();
    s.minPostIntervalMs = 0;
    withRunner(s);
    s.pool.reserve("A");
    const chunks: string[] = [];
    s.clients.add(fakeClient(chunks));

    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/message", {
        text: "later",
        sessionId: "A",
        display: "strip",
      });
      expect(res.status).toBe(202);
      expect(res.json).toMatchObject({ ok: true, display: "strip", queuedForSession: 1 });

      const snapshot = await doFetch(`${base}/api/queue?sessionId=A`);
      expect(snapshot.status).toBe(200);
      const body = (await snapshot.json()) as { items: Array<Record<string, unknown>> };
      expect(body.items).toEqual([
        { id: expect.any(String), text: "later", display: "strip", images: 0, ts: expect.any(Number) },
      ]);
    });

    const events = queueEvents(chunks);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "queue", sessionId: "A", change: "add" });
  });

  it("defaults to the strip and rejects an unknown display", () => {
    expect(parseMessageBody(JSON.stringify({ text: "x" }))).toEqual({
      text: "x",
      images: [],
      display: "strip",
    });
    expect(parseMessageBody(JSON.stringify({ text: "x", display: "steer", clientId: "c1" }))).toMatchObject({
      display: "steer",
      clientId: "c1",
    });
    expect(parseMessageBody(JSON.stringify({ text: "x", display: "chat" }))).toEqual({
      error: "bad_display",
    });
    expect(parseMessageBody(JSON.stringify({ text: "x", display: "weird" }))).toEqual({
      error: "bad_display",
    });
  });

  it("rejects a bad display over HTTP with 400", async () => {
    const s = createWebUiState();
    s.minPostIntervalMs = 0;
    withRunner(s);
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/message", { text: "x", sessionId: "A", display: "x" });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: "bad_display" });
    });
  });

  it("accepts steer while busy without queueing or interrupting", async () => {
    const s = createWebUiState();
    s.minPostIntervalMs = 0;
    withRunner(s);
    s.pool.reserve("A");
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/message", {
        text: "minsk",
        sessionId: "A",
        display: "steer",
        clientId: "c1",
      });
      expect(res.status).toBe(202);
      expect(res.json).toMatchObject({ ok: true, steered: true });
      expect(res.json).not.toHaveProperty("queued");
      const snapshot = await doFetch(`${base}/api/queue?sessionId=A`);
      expect(((await snapshot.json()) as { items: unknown[] }).items).toEqual([]);
    });
  });

  it("GET /api/queue validates the session and returns an empty list", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      expect((await doFetch(`${base}/api/queue`)).status).toBe(400);
      const empty = await doFetch(`${base}/api/queue?sessionId=nope`);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ ok: true, items: [] });
    });
  });

  it("broadcasts cancel and edit with the remaining snapshot", async () => {
    const s = createWebUiState();
    const chunks: string[] = [];
    s.clients.add(fakeClient(chunks));
    const first = s.pool.enqueue("A", "one", [], "A", "chat");
    if (!first) throw new Error("queue unexpectedly full");

    await withServer(s, async (base) => {
      const cancel = await postJson(base, "/api/queue/cancel", { sessionId: "A", id: first.id });
      expect(cancel.status).toBe(200);
    });
    const afterCancel = queueEvents(chunks).at(-1);
    expect(afterCancel).toMatchObject({ change: "cancel", changedId: first.id, items: [] });

    const second = s.pool.enqueue("A", "two", [], "A");
    if (!second) throw new Error("queue unexpectedly full");
    await withServer(s, async (base) => {
      const edit = await postJson(base, "/api/queue/edit", {
        sessionId: "A",
        id: second.id,
        text: "two edited",
      });
      expect(edit.status).toBe(200);
    });
    const afterEdit = queueEvents(chunks).at(-1) ?? {};
    expect(afterEdit).toMatchObject({ change: "edit", changedId: second.id });
    const items = Array.isArray(afterEdit.items) ? afterEdit.items : [];
    expect(items[0]).toMatchObject({
      text: "two edited",
      display: "strip",
    });
  });

  it("broadcasts start when the head is drained into a turn", async () => {
    const s = createWebUiState();
    withRunner(s);
    const chunks: string[] = [];
    s.clients.add(fakeClient(chunks));
    const head = s.pool.enqueue("A", "go", [], "A", "chat");
    if (!head) throw new Error("queue unexpectedly full");

    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/queue/start", { sessionId: "A", id: head.id });
      expect(res.status).toBe(200);
    });
    const start = queueEvents(chunks).find((e) => e.change === "start");
    expect(start).toMatchObject({ sessionId: "A", changedId: head.id, items: [] });
  });

  it("RunPool defaults display to strip and keeps the explicit value", () => {
    const pool = new RunPool(undefined, 5);
    expect(pool.enqueue("A", "a", [], "A")?.display).toBe("strip");
    expect(pool.enqueue("A", "b", [], "A", "chat")?.display).toBe("chat");
    expect(pool.queueItems("A").map((m) => m.display)).toEqual(["strip", "chat"]);
  });
});
