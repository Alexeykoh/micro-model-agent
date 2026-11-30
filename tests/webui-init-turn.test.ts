import { describe, it, expect, vi } from "vitest";
import { join } from "path";
import { applyInitContext } from "../src/modules/onboarding/init-run";
import { INIT_TOOLS } from "../src/modules/onboarding/prompts";
import { submitTurnFromHost } from "../src/modules/webui/session/turns";
import { createWebUiState } from "../src/modules/webui/state";
import { DEFAULTS } from "../src/config/defaults";
import { meta, fakeSessions } from "./helpers/webui-commands";

describe("web init turn scope", () => {
  it("uses the same allowlists as the CLI engine", () => {
    const agent = { pushPromptBlock: vi.fn(), removePromptBlock: vi.fn() };
    const toolCtx: { toolAllowlist?: string[]; writePathAllowlist?: string[] } = {};
    const restore = applyInitContext(agent, toolCtx, "/tmp/ws");
    expect(toolCtx.toolAllowlist).toEqual([...INIT_TOOLS]);
    expect(toolCtx.writePathAllowlist).toEqual([join("/tmp/ws", "AGENTS.md")]);
    restore();
    expect(toolCtx.writePathAllowlist).toBeUndefined();
  });

  it("rejects an init turn into a busy session instead of queueing it", async () => {
    const s = createWebUiState();
    s.config = structuredClone(DEFAULTS);
    s.workspace = "/tmp";
    s.sessionManager = fakeSessions([meta("ses_1", "work", true)], "ses_1");
    // validatePost требует фабрику раннера; заглушка достаточна: busy+init
    // возвращает 409 до создания раннера.
    s.pool.setFactory(() => ({}) as never);
    s.pool.reserve("ses_1");
    const outcome = await submitTurnFromHost(s, "go", { sessionId: "ses_1", init: true });
    expect(outcome).toMatchObject({ ok: false, status: 409, error: "busy" });
    expect(s.pool.queueLen("ses_1")).toBe(0);
  });

  it("fails closed when init scope prerequisites are missing", async () => {
    const s = createWebUiState();
    s.config = structuredClone(DEFAULTS);
    s.workspace = undefined;
    s.sessionManager = fakeSessions([meta("ses_1", "work", true)], "ses_1");
    s.pool.setFactory(
      () =>
        ({
          agent: { pushPromptBlock: vi.fn(), removePromptBlock: vi.fn() },
          contextManager: { addPendingImage: vi.fn() },
          sessionManager: { getSessionDirectory: () => undefined },
          toolCtx: undefined,
        }) as never,
    );
    const outcome = await submitTurnFromHost(s, "go", { sessionId: "ses_1", init: true });
    expect(outcome).toMatchObject({ ok: false, status: 500, error: "spawn_failed" });
    expect(s.pool.isBusy("ses_1")).toBe(false);
  });
});
