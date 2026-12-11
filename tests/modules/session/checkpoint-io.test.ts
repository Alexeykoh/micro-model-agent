import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadCheckpointFile,
  readCheckpointFile,
  saveCheckpointFile,
} from "../../../src/modules/session/checkpoint-io";
import type { TurnCheckpoint } from "../../../src/modules/session/checkpoint";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-checkpoint-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * INV-15: «чекпоинта нет» (нормальный старт) и «чекпоинт не прочитался»
 * (повреждение/чужая версия) — разные состояния; раньше оба давали `null`.
 */
describe("checkpoint read status", () => {
  it("reports missing when there is no checkpoint file", () => {
    expect(readCheckpointFile(tempDir(), null)).toEqual({ status: "missing" });
  });

  it("round-trips a saved checkpoint as ok", () => {
    const dir = tempDir();
    const checkpoint = { v: 1, iteration: 3 } as TurnCheckpoint;
    saveCheckpointFile(dir, checkpoint, null);
    const read = readCheckpointFile(dir, null);
    expect(read.status).toBe("ok");
    if (read.status === "ok") expect(read.value.iteration).toBe(3);
    expect(loadCheckpointFile(dir, null)?.iteration).toBe(3);
  });

  it("reports unreadable for corrupt or foreign-version checkpoints", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "checkpoint.json"), "{broken");
    expect(readCheckpointFile(dir, null).status).toBe("unreadable");

    writeFileSync(join(dir, "checkpoint.json"), JSON.stringify({ v: 99, iteration: 1 }));
    const foreign = readCheckpointFile(dir, null);
    expect(foreign.status).toBe("unreadable");
    if (foreign.status === "unreadable") expect(foreign.cause).toContain("shape or version");
    expect(loadCheckpointFile(dir, null)).toBeNull();
  });
});
