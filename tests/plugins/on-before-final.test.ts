/** Плагинный финальный гейт: первая причина блокирует финал. */
import { describe, expect, it, vi } from "vitest";
import { PluginDispatcher } from "../../src/modules/plugins/dispatch";

const log = { diagnostic: vi.fn() } as never;

describe("PluginDispatcher.runOnBeforeFinal", () => {
  it("returns the first non-empty veto reason", async () => {
    const dispatcher = new PluginDispatcher(
      () => [
        { name: "a", onBeforeFinal: () => "" } as never,
        { name: "b", onBeforeFinal: (_ctx: unknown, text: string) => (text === "done" ? "DoD not met" : null) } as never,
        { name: "c", onBeforeFinal: () => "second" } as never,
      ],
      log,
    );
    await expect(dispatcher.runOnBeforeFinal({}, "done")).resolves.toBe("DoD not met");
    await expect(dispatcher.runOnBeforeFinal({}, "wait")).resolves.toBe("second");
  });

  it("isolates a throwing plugin and allows the final", async () => {
    const dispatcher = new PluginDispatcher(
      () => [{ name: "broken", onBeforeFinal: () => { throw new Error("boom"); } } as never],
      log,
    );
    await expect(dispatcher.runOnBeforeFinal({}, "done")).resolves.toBeNull();
  });
});
