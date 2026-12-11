/**
 * Id сессии не должен адресовать ФС за пределами хранилища (аудит 2026-12-11).
 * Проверяем прямо store: удаление/чтение `../victim` и абсолютного пути не
 * трогает чужой каталог, а невалидный id даёт осмысленный ответ, не throw.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../../src/modules/session/store";
import { InvalidSessionIdError, isSafeSessionIdPath } from "../../src/modules/session/id";

const dirs: string[] = [];

function sandbox(): { base: string; victim: string; store: SessionStore } {
  const root = mkdtempSync(join(tmpdir(), "mma-ses-id-"));
  dirs.push(root);
  const base = join(root, "sessions");
  const victim = join(root, "victim");
  mkdirSync(base, { recursive: true });
  mkdirSync(victim, { recursive: true });
  writeFileSync(join(victim, "meta.json"), "{}");
  const store = new SessionStore(base);
  store.init();
  return { base, victim, store };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("session id → filesystem", () => {
  it("recognises only single path segments as safe", () => {
    expect(isSafeSessionIdPath("ses_abc_123")).toBe(true);
    expect(isSafeSessionIdPath("legacy-id")).toBe(true);
    expect(isSafeSessionIdPath("../victim")).toBe(false);
    expect(isSafeSessionIdPath("..\\victim")).toBe(false);
    expect(isSafeSessionIdPath("/etc/passwd")).toBe(false);
    expect(isSafeSessionIdPath("C:\\win")).toBe(false);
    expect(isSafeSessionIdPath("..")).toBe(false);
    expect(isSafeSessionIdPath("")).toBe(false);
  });

  it("refuses to resolve a session dir outside the base", () => {
    const { store } = sandbox();
    expect(() => store.getSessionDir("../victim")).toThrow(InvalidSessionIdError);
    expect(() => store.getSessionDir("/etc")).toThrow(InvalidSessionIdError);
  });

  it("does not delete a directory reached through traversal or an absolute path", () => {
    const { store, victim } = sandbox();
    store.deleteSession("../victim");
    store.deleteSession(victim);
    expect(existsSync(join(victim, "meta.json"))).toBe(true);
  });

  it("reads of an invalid id are empty, not a throw", () => {
    const { store } = sandbox();
    expect(store.loadMeta("../victim")).toBeNull();
    expect(store.loadMetaWithStatus("../../etc").status).toBe("missing");
    expect(store.loadHistory("../victim")).toEqual([]);
    expect(store.loadSessionLog("../victim")).toEqual([]);
    expect(store.loadCheckpoint("unknown")).toBeNull();
    expect(store.sessionExists("../victim")).toBe(false);
  });

  it("still creates, lists and deletes a valid session", () => {
    const { store } = sandbox();
    const id = "ses_valid_123";
    store.saveMeta(id, {
      id,
      name: "ok",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messageCount: 0,
      model: "m",
      contextWindow: 1024,
    });
    expect(store.sessionExists(id)).toBe(true);
    expect(store.loadMeta(id)?.name).toBe("ok");
    expect(store.listSessions().map((m) => m.id)).toContain(id);
    store.deleteSession(id);
    expect(store.sessionExists(id)).toBe(false);
  });
});
