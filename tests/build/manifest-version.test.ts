import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFragments } from "../../scripts/build-manifest";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-manifest-"));
  dirs.push(dir);
  return dir;
}

function fragment(key: string, version: string): string {
  return JSON.stringify({
    key,
    version,
    sha256: "a".repeat(64),
    size: 10,
    url: `micro-models-agent-${key}.tar.gz`,
  });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("release latest.json version integrity", () => {
  it("accepts fragments matching the package version", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "linux-x64.json"), fragment("linux-x64", "0.26.7"));
    writeFileSync(join(dir, "win32-x64.json"), fragment("win32-x64", "0.26.7"));
    const result = await loadFragments(dir, "0.26.7");
    expect(result.version).toBe("0.26.7");
    expect(Object.keys(result.artifacts).sort()).toEqual(["linux-x64", "win32-x64"]);
  });

  it("fails closed when a fragment carries a different version", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "linux-x64.json"), fragment("linux-x64", "0.26.7"));
    writeFileSync(join(dir, "win32-x64.json"), fragment("win32-x64", "0.26.8"));
    await expect(loadFragments(dir, "0.26.7")).rejects.toThrow(/version 0\.26\.8/);
  });

  it("fails closed when a fragment has no version", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "linux-x64.json"),
      JSON.stringify({ key: "linux-x64", sha256: "a".repeat(64), size: 10, url: "x" }),
    );
    await expect(loadFragments(dir, "0.26.7")).rejects.toThrow(/<missing>/);
  });
});
