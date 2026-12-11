/**
 * WebUI-роуты `/api/sessions/:id`: traversal → 400, битый `%`-escape → 400,
 * отсутствующая (но валидная по форме) сессия → 404, процесс жив.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebUiState } from "../src/modules/webui/state";
import { SessionManager, SessionStore } from "../src/modules/session";
import { doFetch, withServer } from "./helpers/webui-server";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stateWithSession() {
  const dir = mkdtempSync(join(tmpdir(), "mma-web-traversal-"));
  dirs.push(dir);
  const manager = new SessionManager(new SessionStore(dir), {
    model: "m",
    contextWindow: 1024,
    projectDir: dir,
  });
  const meta = manager.create("own");
  const s = createWebUiState();
  s.sessionManager = manager;
  s.workspace = dir;
  return { s, id: meta.id };
}

describe("webui session id traversal", () => {
  it("rejects encoded traversal and absolute paths with 400", async () => {
    const { s } = stateWithSession();
    await withServer(s, async (base) => {
      const traversal = await doFetch(`${base}/api/sessions/..%2F..%2Fetc/history`);
      expect(traversal.status).toBe(400);

      const absolute = await doFetch(`${base}/api/sessions/%2Fetc%2Fpasswd/history`);
      expect(absolute.status).toBe(400);

      const del = await doFetch(`${base}/api/sessions/..%2F..%2Fetc`, { method: "DELETE" });
      expect(del.status).toBe(400);
    });
  });

  it("returns 404 for an unknown but well-formed id", async () => {
    const { s } = stateWithSession();
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/sessions/ses_missing/history`);
      expect(res.status).toBe(404);
    });
  });

  it("survives a malformed percent-escape and keeps serving", async () => {
    const { s } = stateWithSession();
    await withServer(s, async (base) => {
      const broken = await doFetch(`${base}/api/sessions/%E0%A4%A/history`);
      expect(broken.status).toBe(400);

      // Листенер жив: обычный запрос отвечает.
      const alive = await doFetch(`${base}/api/sessions`);
      expect(alive.status).toBe(200);
    });
  });

  it("serves history for the workspace's own session", async () => {
    const { s, id } = stateWithSession();
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/sessions/${id}/history`);
      expect(res.status).toBe(200);
    });
  });
});
