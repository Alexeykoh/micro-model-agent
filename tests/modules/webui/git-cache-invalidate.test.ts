// After a writing git action the server invalidates the snapshot cache; the
// next reader must await a fresh snapshot instead of returning the pre-action
// one (otherwise the Changes tab and diff lag behind the click).
import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGitCache, invalidateGitCache, gitSnapshotCached } from "../../../src/modules/webui/git/snapshot-cache";

const tmpRoots: string[] = [];

function gitIn(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

describe("git snapshot cache invalidation", () => {
  afterEach(() => {
    while (tmpRoots.length) rmSync(tmpRoots.pop()!, { recursive: true, force: true });
  });

  it("waits for a fresh snapshot after explicit invalidation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-git-cache-"));
    tmpRoots.push(dir);
    gitIn(dir, ["init", "-q"]);
    gitIn(dir, ["config", "user.email", "t@example.com"]);
    gitIn(dir, ["config", "user.name", "t"]);
    writeFileSync(join(dir, "a.txt"), "one\n");
    gitIn(dir, ["add", "a.txt"]);
    gitIn(dir, ["commit", "-q", "-m", "init"]);

    writeFileSync(join(dir, "a.txt"), "two\n");
    const cache = createGitCache();
    const before = await gitSnapshotCached(cache, dir, 0);
    expect(before?.files?.[0]).toMatchObject({ path: "a.txt", index: " ", worktree: "M" });

    gitIn(dir, ["add", "a.txt"]);
    invalidateGitCache(cache);
    const after = await gitSnapshotCached(cache, dir, 0);
    expect(after?.files?.[0]).toMatchObject({ path: "a.txt", index: "M", worktree: " " });
  });
});
