import { describe, it, expect, vi } from "vitest";
import { join } from "path";
import { applyInitContext, runInitTurn } from "../../src/modules/onboarding/init-run";
import { INIT_SYSTEM_PROMPT, INIT_TOOLS } from "../../src/modules/onboarding/prompts";

function deps() {
  return {
    baseDir: "/tmp/ws",
    agent: { pushPromptBlock: vi.fn(), removePromptBlock: vi.fn() },
    toolCtx: {} as { toolAllowlist?: string[]; writePathAllowlist?: string[] },
    runAgent: vi.fn(async () => {}),
  };
}

describe("init engine", () => {
  it("sets block and allowlists, then restores them on success", async () => {
    const d = deps();
    let seen: string[] | undefined;
    d.runAgent.mockImplementation(async () => {
      seen = [...(d.toolCtx.toolAllowlist ?? [])];
    });
    await runInitTurn(d, "go");
    expect(seen).toEqual([...INIT_TOOLS]);
    expect(d.toolCtx.writePathAllowlist).toBeUndefined();
    expect(d.agent.pushPromptBlock).toHaveBeenCalledWith(
      expect.objectContaining({ content: INIT_SYSTEM_PROMPT, source: "onboarding" }),
    );
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });

  it("restores context even when the turn throws", async () => {
    const d = deps();
    d.runAgent.mockImplementation(async () => {
      throw new Error("boom");
    });
    await expect(runInitTurn(d, "go")).rejects.toThrow("boom");
    expect(d.toolCtx.toolAllowlist).toBeUndefined();
    expect(d.toolCtx.writePathAllowlist).toBeUndefined();
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });

  it("restores context when the caller invokes applyInitContext directly", () => {
    const d = deps();
    const restore = applyInitContext(d.agent, d.toolCtx, d.baseDir);
    expect(d.toolCtx.writePathAllowlist).toEqual([join("/tmp/ws", "AGENTS.md")]);
    restore();
    expect(d.toolCtx.toolAllowlist).toBeUndefined();
    expect(d.agent.removePromptBlock).toHaveBeenCalledOnce();
  });
});
