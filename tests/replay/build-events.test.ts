import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLogEntries } from "../../src/modules/session/log-file";
import type { SessionLogEntry } from "../../src/modules/session/store";

/**
 * Replay обязан переносить новые `build_applied`/`build_rolled_back` и
 * неизвестные будущие типы, не считая их содержимым диалога (BC3 §7).
 */
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function line(entry: Record<string, unknown>): string {
  return JSON.stringify(entry);
}

describe("build events: replay tolerates additive types", () => {
  it("reads old and new log lines together", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-replay-build-"));
    tempDirs.push(dir);
    const path = join(dir, "session.jsonl");
    writeFileSync(
      path,
      [
        line({ ts: "2026-11-01T00:00:00.000Z", type: "user", source: "core", content: "hi" }),
        line({
          ts: "2026-11-01T00:00:01.000Z",
          type: "build_applied",
          source: "core",
          edition: "e",
          revision: "sha256:a",
          previous: null,
          layers: [{ id: "l", source: "managed://x", order: 1, fingerprint: "sha256:b" }],
        }),
        line({
          ts: "2026-11-01T00:00:02.000Z",
          type: "build_rolled_back",
          source: "core",
          from: "sha256:a",
          to: "sha256:c",
          reason: "manual",
        }),
        line({ ts: "2026-11-01T00:00:03.000Z", type: "future_event", source: "core" }),
        "",
      ].join("\n"),
    );

    const entries = readLogEntries(path) as SessionLogEntry[];
    expect(entries.map((e) => e.type)).toEqual([
      "user",
      "build_applied",
      "build_rolled_back",
      "future_event",
    ]);
    const applied = entries[1];
    expect(applied.type).not.toBe("user");
    expect(applied.type).not.toBe("assistant");
    expect(applied.layers?.[0].fingerprint).toBe("sha256:b");
    expect(JSON.stringify(entries)).not.toContain("secret-value");
  });
});
