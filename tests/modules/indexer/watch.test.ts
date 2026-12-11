import { describe, expect, it } from "vitest";
import type { Indexer } from "../../../src/modules/indexer/walker";
import { IndexWatch } from "../../../src/modules/indexer/watch";

interface LogEntry {
  msg: string;
  meta?: Record<string, unknown>;
}

function capturingLogger(): { logger: { warn(msg: string, meta?: Record<string, unknown>): void }; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  return {
    entries,
    logger: {
      warn(msg, meta) {
        entries.push({ msg, ...(meta ? { meta } : {}) });
      },
    },
  };
}

function stubIndexer(watch: (cb: (event: string, file: string | null) => void) => void): Indexer {
  return { watch, unwatch: () => {} } as unknown as Indexer;
}

const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** INV-15: best-effort вотчер не должен молча отваливаться. */
describe("IndexWatch diagnostics", () => {
  it("logs a failed rebuild with its cause", async () => {
    const capture = capturingLogger();
    let settled = 0;
    const watch = new IndexWatch(
      stubIndexer((cb) => cb("change", "src/a.ts")),
      () => Promise.reject(new Error("walk failed")),
      capture.logger,
      1,
    );
    watch.start(() => settled++);
    await tick();
    expect(capture.entries[0]).toMatchObject({ msg: "index watcher rebuild failed" });
    expect(capture.entries[0].meta?.operation).toBe("indexer.watch.rebuild");
    expect(capture.entries[0].meta?.cause).toBe("walk failed");
    expect(settled).toBe(1);
    watch.stop();
  });

  it("logs an unavailable watcher instead of just staying inactive", () => {
    const capture = capturingLogger();
    const watch = new IndexWatch(
      stubIndexer(() => {
        throw new Error("ENOSPC");
      }),
      () => Promise.resolve(),
      capture.logger,
    );
    watch.start();
    expect(watch.active).toBe(false);
    expect(capture.entries[0]).toMatchObject({ msg: "index watcher unavailable" });
    expect(capture.entries[0].meta?.cause).toBe("ENOSPC");
  });
});
