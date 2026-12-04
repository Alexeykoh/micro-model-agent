// Guard: хуки плагинов обязаны получать `baseDir` рабочей папки сессии (`-d`),
// иначе плагин читает `.env`/настройки из `process.cwd()` — папки запуска, а не
// проекта. Симптом: `mma web -d <project>` из другого каталога подменяет плагину
// проект (press-f-tasks брал чужой токен и оставался offline).
import { describe, expect, it, vi } from "vitest";
import { ensureSessionStart } from "../src/core/agent/session-start";
import { hookContext } from "../src/core/agent/hook-context";
import { renderToolResultMeta } from "../src/core/agent/tool-result-meta";

const baseDir = "E:/workspace/project";
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  diagnostic: vi.fn(),
  error: vi.fn(),
} as never;

describe("baseDir в контексте хуков плагинов", () => {
  it("hookContext берёт baseDir сессии и мету активной сессии", () => {
    const meta = { id: "ses_1", projectDir: baseDir };
    const ctx = hookContext({
      baseDir,
      logger,
      contextManager: {} as never,
      sessionManager: { getActiveMeta: () => meta } as never,
    });

    expect(ctx.baseDir).toBe(baseDir);
    expect(ctx.sessionManager).toEqual(meta);
  });

  it("onSessionStart получает baseDir, а не process.cwd()", async () => {
    const runOnSessionStart = vi.fn();
    const deps = {
      baseDir,
      logger,
      pluginManager: { runOnSessionStart } as never,
      contextManager: { getActiveHistory: () => [], addMessage: vi.fn() } as never,
      sessionManager: { getActiveMeta: () => undefined } as never,
      promptBlocks: [],
      config: {},
      envReport: undefined,
    } as never;

    await ensureSessionStart(
      {
        deps,
        systemPromptAdded: false,
        overflowResolved: true,
        overflowFingerprint: "fp",
        buildSystemPrompt: () =>
          ({ prompt: "sys", excluded: [], fingerprint: "fp" }) as never,
        resolvePromptOverflowOnce: async () => {},
        refreshSystemPrompt: () => {},
      },
      { logSessionStart: vi.fn(), logSystem: vi.fn() } as never,
    );

    expect(runOnSessionStart).toHaveBeenCalledWith(
      expect.objectContaining({ baseDir }),
    );
  });

  it("onMeta получает baseDir при рендере результата тула", () => {
    const runOnMeta = vi.fn().mockReturnValue("meta");

    renderToolResultMeta(
      {
        pluginManager: { runOnMeta } as never,
        contextManager: {},
        logger,
        baseDir,
      },
      2,
      { success: true, output: "ok" } as never,
      undefined,
    );

    expect(runOnMeta).toHaveBeenCalledWith(
      expect.objectContaining({ baseDir }),
      "ok",
    );
  });
});
