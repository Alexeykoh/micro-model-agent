import { describe, it, expect, vi, afterEach } from "vitest";
import {
  handleInterruptOrExit,
  clearPendingForceExitTimer,
} from "../../src/cli/repl-listeners";
import { handleSpecialKey } from "../../src/cli/repl-keys";

function makeOutput() {
  const lines: string[] = [];
  return {
    lines,
    channel: { writeLine: (s: string) => void lines.push(s) } as never,
  };
}

describe("REPL interrupt (ESC / Ctrl+C)", () => {
  afterEach(() => {
    clearPendingForceExitTimer();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("single ESC aborts the run", () => {
    let shutdowns = 0;
    const { channel } = makeOutput();
    const host = {
      agentRunning: true,
      pendingClipboardImage: null,
      rl: {} as never,
      agent: { shutdown: () => void shutdowns++ } as never,
      output: channel,
    };
    const swallowed = handleSpecialKey(host, "", { name: "escape", sequence: "" });
    expect(swallowed).toBe(true);
    expect(shutdowns).toBe(1);
  });

  it("single ESC in idle is swallowed without shutdown", () => {
    let shutdowns = 0;
    const { channel } = makeOutput();
    const host = {
      agentRunning: false,
      pendingClipboardImage: null,
      rl: {} as never,
      agent: { shutdown: () => void shutdowns++ } as never,
      output: channel,
    };
    const swallowed = handleSpecialKey(host, "", { name: "escape", sequence: "" });
    expect(swallowed).toBe(true);
    expect(shutdowns).toBe(0);
  });

  it("Ctrl+C path during run shuts down and force-exits after 5s", () => {
    vi.useFakeTimers();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    let shutdowns = 0;
    const { channel } = makeOutput();
    const host = {
      agentRunning: true,
      agent: { shutdown: () => void shutdowns++ } as never,
      output: channel,
    };
    handleInterruptOrExit(host);
    expect(shutdowns).toBe(1);
    expect(host.agentRunning).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("Ctrl+C path in idle exits immediately", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const { channel } = makeOutput();
    const host = {
      agentRunning: false,
      agent: { shutdown: () => void vi.fail("must not shut down when idle") } as never,
      output: channel,
    };
    handleInterruptOrExit(host);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("clearing the pending force-exit prevents the delayed exit", () => {
    vi.useFakeTimers();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const { channel } = makeOutput();
    const host = {
      agentRunning: true,
      agent: { shutdown: () => {} } as never,
      output: channel,
    };
    handleInterruptOrExit(host);
    // Ход сел чисто (repl-run finally): снимаем взведённый выход.
    clearPendingForceExitTimer();
    vi.advanceTimersByTime(6000);
    expect(exit).not.toHaveBeenCalled();
  });
});
