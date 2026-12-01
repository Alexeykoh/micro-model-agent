/**
 * INV-15: неизвестная цена модели — не «бесплатно», а отсутствие данных.
 * `logStructured` пишется один раз на модель, иначе каждый LLM-вызов с
 * незнакомой моделью спамил бы `app.jsonl`.
 */
import { describe, expect, it, vi } from "vitest";
import { CostTracker } from "../src/modules/pricing";

const config = { enabled: true, overrides: {} };

describe("pricing unknown signal", () => {
  it("logs once per model when the price is unknown", () => {
    const logStructured = vi.fn();
    const tracker = new CostTracker("unknown-model", config, { logStructured });

    tracker.record(1000, 1000, "zen");
    tracker.record(2000, 2000, "go");
    tracker.setModel("another-unknown");
    tracker.record(1000, 0, "zen");

    expect(logStructured).toHaveBeenCalledTimes(2);
    expect(logStructured.mock.calls[0]).toEqual([
      "pricing_unknown",
      expect.objectContaining({
        model: "unknown-model",
        provider: "zen",
        operation: "pricing.cost",
        kind: "degraded",
      }),
    ]);
    expect(logStructured.mock.calls[1][1]).toMatchObject({ model: "another-unknown" });
  });

  it("does not log for a model with a known price", () => {
    const logStructured = vi.fn();
    const tracker = new CostTracker("gpt-5.5", config, { logStructured });

    tracker.record(1_000_000, 0);

    expect(logStructured).not.toHaveBeenCalled();
  });
});
