// REPL history must follow MMA_CONFIG_DIR: a piped `/exit` writes into the
// isolated config dir, never into the real ~/.mma/repl-history.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REAL_HISTORY = join(homedir(), ".mma", "repl-history");
const dirs: string[] = [];

function hashFile(path: string): string | null {
  return existsSync(path)
    ? createHash("sha256").update(readFileSync(path)).digest("hex")
    : null;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("REPL history isolation", () => {
  it("writes history inside MMA_CONFIG_DIR and leaves the real ~/.mma untouched", () => {
    const root = mkdtempSync(join(tmpdir(), "mma-repl-isolation-"));
    dirs.push(root);
    const configDir = join(root, "config");
    const workspace = join(root, "workspace");
    mkdirSync(join(configDir, "config"), { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      join(configDir, "config", "core.json"),
      JSON.stringify({
        version: "2.0.0",
        model: "test",
        contextWindow: 32768,
        locale: "en",
        provider: { type: "openai-compat", baseUrl: "http://127.0.0.1:1/v1", apiKey: "test" },
      }),
    );

    const before = hashFile(REAL_HISTORY);
    const r = spawnSync(
      process.execPath,
      ["run", join(REPO_ROOT, "src", "cli", "main.ts")],
      {
        cwd: workspace,
        env: {
          ...process.env,
          MMA_CONFIG_DIR: configDir,
          MMA_LSP_OFFLINE: "1",
          MMA_LOCALE: "en",
        },
        input: "/config\n/exit\n",
        encoding: "utf8",
        timeout: 90_000,
      },
    );
    expect(r.error).toBeUndefined();
    expect(existsSync(join(configDir, "repl-history"))).toBe(true);
    expect(hashFile(REAL_HISTORY)).toBe(before);
  }, 30_000);
});
