/**
 * INV-15: reconfigure догоняет закешированные раннеры best-effort. Раньше отказ
 * раннера глотался: сессия оставалась на старом конфиге без единого следа.
 */
import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config/types";
import type { Logger } from "../../src/logger/app-logger";
import { createWebUiState } from "../../src/modules/webui/state";
import { reconfigureRunners } from "../../src/modules/webui/settings/reconfigure";

describe("webui reconfigure runner signal", () => {
  it("writes module_degraded when a pooled runner rejects the config", async () => {
    const logSilent = vi.fn();
    const state = createWebUiState();
    state.logger = { logSilent } as unknown as Logger;
    state.pool.setFactory(
      (id: string) =>
        ({
          sessionId: id,
          agent: {
            reconfigure: () => {
              throw new Error("runner is shutting down");
            },
          },
          shutdown: () => {},
        }) as never,
    );
    state.pool.getOrCreateRunner("s1");

    try {
      await reconfigureRunners(state, {} as AppConfig);
    } finally {
      state.pool.clear();
    }

    expect(logSilent).toHaveBeenCalledTimes(1);
    expect(logSilent.mock.calls[0][1]).toContain("webui.reconfigure_runner");
    expect(logSilent.mock.calls[0][2]).toMatchObject({
      operation: "webui.reconfigure_runner",
      kind: "failed",
      detail: { runner: "s1" },
    });
  });
});
