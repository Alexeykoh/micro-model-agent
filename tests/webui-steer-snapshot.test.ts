// Reconnect/boot: `GET /api/steer` must replay pending steer messages through
// the same client handler as SSE `add`, with no duplicate blocks on a replay.
import { describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";
import { loadSteer } from "../src/modules/webui/assets/js/session/steer-sse";
import { tabs as tabState } from "../src/modules/webui/assets/js/store";
import type { Dict } from "../src/modules/webui/assets/js/core/store/types";

function pendingItem(): Dict {
  return {
    id: "srv-1",
    clientId: "cli-1",
    sessionId: "A",
    text: "take the left road",
    images: [],
    ts: 1,
  };
}

describe("steer snapshot replay", () => {
  it("fetches the owning session's snapshot and upserts by clientId", async () => {
    const win = setupHappyDom('<div id="msgs"><div class="feed" data-session="A"></div></div>');
    const feed = win.document.querySelector<HTMLElement>('[data-session="A"]');
    expect(feed).not.toBeNull();
    tabState.tabs = [{ id: "A", kind: "session", feed }] as Dict[];

    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ ok: true, items: [pendingItem()] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await loadSteer({ id: "A" });
      expect(urls[0]).toContain("/api/steer?sessionId=A");
      expect(feed?.textContent).toContain("take the left road");
      expect(feed?.querySelectorAll("[data-steer-id]")).toHaveLength(1);

      // A repeated snapshot after another reconnect must not duplicate the block.
      await loadSteer({ id: "A" });
      expect(feed?.querySelectorAll("[data-steer-id]")).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
      tabState.tabs = [];
    }
  });

  it("ignores a snapshot from an old server without a steer endpoint", async () => {
    setupHappyDom('<div id="msgs"><div class="feed" data-session="A"></div></div>');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
    try {
      await expect(loadSteer({ id: "A" })).resolves.toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
