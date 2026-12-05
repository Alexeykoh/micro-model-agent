// Режим хоста планировщика отделён от one-shot флага CLI.
import { describe, expect, it } from "vitest";
import {
  isOneShotMode,
  isSchedulerHostMode,
  setOneShotMode,
  setSchedulerHostMode,
} from "../../src/core/bootstrap/state";

describe("scheduler host mode", () => {
  it("is enabled by default (REPL, web, serve)", () => {
    expect(isSchedulerHostMode()).toBe(true);
  });

  it("is not switched off by the one-shot flag alone", () => {
    setOneShotMode(true);
    expect(isOneShotMode()).toBe(true);
    expect(isSchedulerHostMode()).toBe(true);
    setOneShotMode(false);
  });

  it("can be disabled explicitly for one-shot commands", () => {
    setSchedulerHostMode(false);
    expect(isSchedulerHostMode()).toBe(false);
    setSchedulerHostMode(true);
    expect(isSchedulerHostMode()).toBe(true);
  });
});
