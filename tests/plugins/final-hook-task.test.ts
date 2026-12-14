/**
 * Плагинный финальный гейт получает запрос пользователя: без `task` плагин не
 * может отличить «сделай» от «выполнена?» и разворачивает status-вопрос
 * в реализацию (ses_mxnazmfq).
 */
import { describe, it, expect } from "vitest";
import { applyPluginFinalVeto } from "../../src/core/agent/final-plugin-gate";
import type { AgentDeps } from "../../src/core/agent";

describe("plugin final gate context", () => {
  it("passes the user's request to onBeforeFinal", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const host = {
      pluginManager: {
        runOnBeforeFinal: async (ctx: Record<string, unknown>) => {
          seen.push(ctx);
          return null;
        },
      },
      contextManager: { addMessage: () => {} },
    } as unknown as AgentDeps;
    const input = {
      input: "Задача F3TLCZ выполнена?",
      state: { suppressRepetitionRetry: false },
    };

    const vetoed = await applyPluginFinalVeto(host, input as never, "Задача в работе.");

    expect(vetoed).toBe(false);
    expect(seen[0]?.task).toBe("Задача F3TLCZ выполнена?");
  });
});
