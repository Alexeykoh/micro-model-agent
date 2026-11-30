import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "../src/modules/session/manager";
import { SessionModule } from "../src/modules/session/module";
import { SessionStore } from "../src/modules/session/store";

/**
 * Регресс из сессии ses_mx30t8rm_icsozigrzeatuscj: авто-заголовок менял
 * meta.name посреди сессии, а блок читал имя каждый ход — ломался префикс system.
 */
describe("session prompt block stability", () => {
  let tmpDir: string;
  let manager: SessionManager;
  let sessionModule: SessionModule;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "mma-session-prompt-"));
    const store = new SessionStore(tmpDir);
    store.init();
    manager = new SessionManager(store, {
      model: "m",
      contextWindow: 4096,
      projectDir: "/test",
    });
    sessionModule = new SessionModule(manager);
    manager.create("Новый чат");
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("не меняется после авто-генерации заголовка", () => {
    const before = sessionModule.getSystemPromptBlock()?.content ?? "";
    expect(before).toContain("model: m");

    const id = manager.getActiveMeta()?.id ?? "";
    manager.rename(id, "Сгенерированный заголовок", "auto");

    const after = sessionModule.getSystemPromptBlock()?.content ?? "";
    expect(after).toBe(before);
  });

  it("не содержит имя сессии: оно недоступно через этот блок", () => {
    const block = sessionModule.getSystemPromptBlock();
    expect(block?.content).not.toContain("Новый чат");
    expect(block?.content).toContain("model: m");
    expect(block?.content).toContain("context: 4096 tokens");
  });
});
