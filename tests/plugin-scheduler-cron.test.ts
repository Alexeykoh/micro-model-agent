// Планирование тиков: croner, таймзоны, отсутствие replay пропущенных тиков.
import { describe, expect, it } from "vitest";
import { nextRunAfter, scheduleCron, scheduleEvery } from "../src/modules/plugins/scheduler/cron";

describe("nextRunAfter", () => {
  it("returns the next occurrence strictly after the given moment", () => {
    const after = new Date("2026-12-05T08:00:00.000Z");
    const next = nextRunAfter("0 9 * * *", "UTC", after);
    expect(next?.toISOString()).toBe("2026-12-05T09:00:00.000Z");
  });

  it("respects timezone", () => {
    const after = new Date("2026-12-05T08:00:00.000Z");
    const next = nextRunAfter("0 9 * * *", "Europe/Moscow", after);
    expect(next?.toISOString()).toBe("2026-12-06T06:00:00.000Z");
  });

  it("supports second-level patterns", () => {
    const after = new Date("2026-12-05T08:00:00.000Z");
    const next = nextRunAfter("*/5 * * * * *", "UTC", after);
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeGreaterThan(after.getTime());
  });
});

describe("tick handles", () => {
  it("scheduleEvery fires on the injected global timer and stops cleanly", async () => {
    const original = globalThis.setInterval;
    const originalClear = globalThis.clearInterval;
    let captured: (() => void) | null = null;
    let cleared = false;
    // Подмена только на время теста; early-return не допустим — иначе тест пустой.
    (globalThis as { setInterval: typeof setInterval }).setInterval = ((fn: () => void) => {
      captured = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    (globalThis as { clearInterval: typeof clearInterval }).clearInterval = (() => {
      cleared = true;
    }) as typeof clearInterval;
    try {
      let ticks = 0;
      const handle = scheduleEvery(1000, { onTick: () => { ticks++; }, onError: () => {} });
      expect(captured).not.toBeNull();
      captured!();
      expect(ticks).toBe(1);
      handle.stop();
      expect(cleared).toBe(true);
    } finally {
      globalThis.setInterval = original;
      globalThis.clearInterval = originalClear;
    }
  });

  it("scheduleCron returns a stoppable handle", () => {
    const handle = scheduleCron("0 9 * * *", "UTC", { onTick: () => {}, onError: () => {} });
    expect(typeof handle.stop).toBe("function");
    expect(() => handle.stop()).not.toThrow();
  });
});
