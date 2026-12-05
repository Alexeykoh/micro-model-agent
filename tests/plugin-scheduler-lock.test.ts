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
});
