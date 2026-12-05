// Гарантированная остановка управляемых процессов при любом выходе MMA.
// `shutdownAgent()` вызывается не на всех путях (crash, прямой process.exit()),
// поэтому реестр ставит хуки exit/beforeExit и чистит всё сам.
import { describe, it, expect, afterEach } from "vitest";
import { cleanupProcessesOnExit, processRegistry } from "../src/modules/processes";

const started: string[] = [];

function longCommand(): string {
  return `"${process.execPath}" -e "setTimeout(function(){}, 4000)"`;
}

afterEach(() => {
  for (const id of started.splice(0)) processRegistry.remove(id);
});

describe("process exit cleanup", () => {
  it("installs exit hooks on first start", () => {
    const before = process.listenerCount("exit");
    const entry = processRegistry.start(longCommand(), process.cwd(), "ses_exit_hook", {
      force: true,
    });
    started.push(entry.id);
    expect(process.listenerCount("exit")).toBeGreaterThan(before);
  });

  it("kills every running process on exit, across sessions", () => {
    const a = processRegistry.start(longCommand(), process.cwd(), "ses_exit_a", { force: true });
    const b = processRegistry.start(longCommand(), process.cwd(), "ses_exit_b", { force: true });
    started.push(a.id, b.id);
    expect(processRegistry.get(a.id)?.status).toBe("running");
    expect(processRegistry.get(b.id)?.status).toBe("running");

    cleanupProcessesOnExit();

    expect(processRegistry.get(a.id)?.status).toBe("killed");
    expect(processRegistry.get(b.id)?.status).toBe("killed");
  });

  it("is idempotent — a second cleanup does not throw", () => {
    const entry = processRegistry.start(longCommand(), process.cwd(), "ses_exit_idem", {
      force: true,
    });
    started.push(entry.id);
    cleanupProcessesOnExit();
    expect(() => cleanupProcessesOnExit()).not.toThrow();
    expect(processRegistry.get(entry.id)?.status).toBe("killed");
  });
});
