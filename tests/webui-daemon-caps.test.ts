/**
 * Daemon-адаптер не обходит транспортные капы web: тело сверх маршрутного
 * капа → 413; `POST /api/message` проходит тот же `parseMessageBody`, что и
 * обычный web (картинки/display/кап текста).
 */
import { describe, expect, it } from "vitest";
import { createWebUiState } from "../src/modules/webui/state";
import type { WebDaemonHost } from "../src/modules/webui/daemon-contracts";
import { doFetch, withServer } from "./helpers/webui-server";

function fakeDaemon() {
  const submitted: Array<{ text: string; images?: string[] }> = [];
  const host = {
    setConfig: async () => ({ ok: true, persisted: true }),
    setSessionId: () => {},
    submit: async (text: string, opts?: { images?: string[] }) => {
      submitted.push({ text, ...(opts?.images ? { images: opts.images } : {}) });
      return { jobId: "j" };
    },
  } as unknown as WebDaemonHost;
  return { host, submitted };
}

function stateWithDaemon(host: WebDaemonHost) {
  const s = createWebUiState();
  s.daemon = host;
  s.bridge = host;
  return s;
}

describe("daemon transport caps", () => {
  it("returns 413 for a body over the route cap", async () => {
    const { host } = fakeDaemon();
    const s = stateWithDaemon(host);
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "x", value: "y".repeat(2 * 1024 * 1024) }),
      });
      expect(res.status).toBe(413);
    });
  });

  it("validates images and display instead of trusting raw JSON", async () => {
    const { host, submitted } = fakeDaemon();
    const s = stateWithDaemon(host);
    await withServer(s, async (base) => {
      const post = async (body: unknown) =>
        doFetch(`${base}/api/message`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      const tooMany = await post({
        text: "hi",
        images: Array.from({ length: 11 }, () => "data:image/png;base64,AAAA"),
      });
      expect(tooMany.status).toBe(400);
      expect(((await tooMany.json()) as { error: string }).error).toBe("too many images");

      const badImage = await post({ text: "hi", images: ["file:///etc/passwd"] });
      expect(badImage.status).toBe(400);
      expect(((await badImage.json()) as { error: string }).error).toBe("invalid image");

      const badDisplay = await post({ text: "hi", display: "popup" });
      expect(badDisplay.status).toBe(400);
      expect(((await badDisplay.json()) as { error: string }).error).toBe("bad_display");

      expect(submitted).toEqual([]);
    });
  });

  it("caps the message text like the regular web path", async () => {
    const { host, submitted } = fakeDaemon();
    const s = stateWithDaemon(host);
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "x".repeat(40_000) }),
      });
      expect(res.status).toBe(202);
    });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text.length).toBe(32 * 1024);
  });
});
