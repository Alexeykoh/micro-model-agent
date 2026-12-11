/**
 * `/v1/sessions/:id` не должен адресовать ФС за пределы хранилища: encoded
 * traversal/абсолютный путь → 400 `validation`; обычный неизвестный id → 404.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startAgentService, type ServiceHandle } from "../../src/modules/service/module";
import { httpJson } from "./http-client";
import { cleanupServiceDir, makeServiceDeps, tempServiceDir } from "./harness";

let dir: string;
let handle: ServiceHandle | undefined;

beforeEach(() => {
  dir = tempServiceDir();
});
afterEach(() => {
  handle?.stop();
  handle = undefined;
  cleanupServiceDir(dir);
});

async function boot(): Promise<string> {
  handle = startAgentService(makeServiceDeps({ dir }));
  return await handle.url;
}

describe("service session id traversal", () => {
  it("rejects encoded traversal and absolute paths with 400 validation", async () => {
    const url = await boot();
    for (const path of [
      "/v1/sessions/..%2F..%2Fetc",
      "/v1/sessions/%2Fetc%2Fpasswd",
      "/v1/sessions/..%5C..%5Cwin",
    ]) {
      const res = await httpJson(`${url}${path}`);
      expect(res.status, path).toBe(400);
      expect(res.json.type).toContain("validation");
    }
  });

  it("still returns 404 for an unknown but well-formed id", async () => {
    const url = await boot();
    const res = await httpJson(`${url}/v1/sessions/ses_missing`);
    expect(res.status).toBe(404);
  });

  it("reads and deletes the session it created", async () => {
    const url = await boot();
    const created = await httpJson(`${url}/v1/sessions`, { method: "POST", json: {} });
    const id = created.json.id as string;
    expect((await httpJson(`${url}/v1/sessions/${id}`)).status).toBe(200);
    expect((await httpJson(`${url}/v1/sessions/${id}`, { method: "DELETE" })).status).toBe(204);
  });
});
