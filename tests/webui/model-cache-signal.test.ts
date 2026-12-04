/**
 * INV-15: провайдер ответил пустым списком моделей — это не «моделей нет» и не
 * «всё хорошо». Сигнал `provider_degraded` в `app.jsonl` нужен один на серию,
 * иначе каждый рендер панели писал бы новую строку.
 */
import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config/types";
import { makeModelCache } from "../../src/runtime/model-cache";

const config = { provider: { active: "p" } } as unknown as AppConfig;

describe("model cache degraded signal", () => {
  it("reports an empty model list once per provider", async () => {
    const logSilent = vi.fn();
    const agent = {
      getProviderFor: () => ({ listModels: async () => [] as string[] }),
    };
    const cache = makeModelCache(agent, config, { logSilent });

    await cache.refresh();
    await cache.refresh();

    const calls = logSilent.mock.calls.filter((c) =>
      String(c[1]).includes("provider.models_refresh"),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toMatchObject({
      source: "module:webui",
      operation: "provider.models_refresh",
      kind: "degraded",
      cause: "returned an empty model list",
    });
  });

  it("does not report a non-empty list", async () => {
    const logSilent = vi.fn();
    const agent = {
      getProviderFor: () => ({ listModels: async () => ["m1", "m2"] }),
    };
    const cache = makeModelCache(agent, config, { logSilent });

    await cache.refresh();

    expect(logSilent).not.toHaveBeenCalled();
    expect(cache.get()).toEqual(["m1", "m2"]);
  });
});
