// Блокировка планировщика: исключительный владелец, standby, снятие.
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireSchedulerLock, isSchedulerLocked } from "../src/modules/plugins/scheduler/lock";

function lockFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-sched-lock-"));
  const path = join(dir, "scheduler.json");
  writeFileSync(path, "{}", "utf8");
  return path;
}

const opts = { staleMs: 10_000, onCompromised: () => {} };

/** Записывает диагностику лока для проверки busy/error. */
function captureLog(): {
  log: { diagnostic(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>): void };
  entries: Array<{ level: string; message: string; meta?: Record<string, unknown> }>;
} {
  const entries: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
  return {
    entries,
    log: {
      diagnostic(level, message, meta) {
        entries.push({ level, message, ...(meta ? { meta } : {}) });
      },
    },
  };
}

describe("scheduler lock", () => {
  it("gives the lock to exactly one owner and frees it on release", async () => {
    const file = lockFile();
    const first = await acquireSchedulerLock(file, opts);
    expect(first).not.toBeNull();
    expect(await isSchedulerLocked(file, opts.staleMs)).toBe(true);
    expect(await acquireSchedulerLock(file, opts)).toBeNull();

    await first!.release();
    expect(await isSchedulerLocked(file, opts.staleMs)).toBe(false);
    const second = await acquireSchedulerLock(file, opts);
    expect(second).not.toBeNull();
    await second!.release();
  });

  it("reports a free file as unlocked", async () => {
    expect(await isSchedulerLocked(lockFile(), opts.staleMs)).toBe(false);
  });

  it("logs busy as info, not as a generic failure", async () => {
    const file = lockFile();
    const first = await acquireSchedulerLock(file, opts);
    const capture = captureLog();
    expect(await acquireSchedulerLock(file, { ...opts, log: capture.log })).toBeNull();
    expect(capture.entries[0]).toMatchObject({ level: "info", message: "scheduler lock busy" });
    expect(capture.entries[0].meta?.reason).toBe("busy");
    await first!.release();
  });

  it("logs a real filesystem error as warn (EACCES/ENOENT is not 'busy')", async () => {
    const capture = captureLog();
    const missingParent = join(mkdtempSync(join(tmpdir(), "mma-sched-lock-")), "nope", "scheduler.json");
    expect(await acquireSchedulerLock(missingParent, { ...opts, log: capture.log })).toBeNull();
    expect(capture.entries[0]).toMatchObject({ level: "warn", message: "scheduler lock error" });
    expect(capture.entries[0].meta?.reason).toBe("error");
    expect(String(capture.entries[0].meta?.cause ?? "")).not.toBe("");
  });
});
