// Supply-chain guard: package.json and bun.lock must describe the same direct
// dependencies. The guard is deterministic (no registry calls) so it can run
// in pre-commit; CI keeps enforcement via `bun install --frozen-lockfile`.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  comparePackageAndLock,
  formatMismatches,
  parseLockfile,
} from "../scripts/check-lockfile";

const tempDirs: string[] = [];

function fixtureDir(pkg: string, lock: string): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-lockcheck-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "package.json"), pkg);
  writeFileSync(join(dir, "bun.lock"), lock);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-lockfile", () => {
  it("reports no drift when the lock has the same specifiers as package.json", () => {
    const pkg = { dependencies: { commander: "^12.0.0" }, devDependencies: { vitest: "^4.1.11" } };
    const lock = { workspaces: { "": { dependencies: { commander: "^12.0.0" }, devDependencies: { vitest: "^4.1.11" } } } };
    expect(comparePackageAndLock(pkg, lock)).toEqual([]);
  });

  it("reports a changed specifier with both values", () => {
    const pkg = { dependencies: { commander: "^13.0.0" } };
    const lock = { workspaces: { "": { dependencies: { commander: "^12.0.0" } } } };
    expect(comparePackageAndLock(pkg, lock)).toEqual([
      {
        field: "dependencies",
        name: "commander",
        pkg: "^13.0.0",
        lock: "^12.0.0",
      },
    ]);
  });

  it("reports a dependency removed from package.json but left in the lock", () => {
    const pkg = { dependencies: {} };
    const lock = { workspaces: { "": { dependencies: { commander: "^12.0.0" } } } };
    expect(comparePackageAndLock(pkg, lock)).toEqual([
      {
        field: "dependencies",
        name: "commander",
        pkg: "<missing>",
        lock: "^12.0.0",
      },
    ]);
  });

  it("parses the real bun.lock with trailing commas and finds no drift", () => {
    const root = process.cwd();
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const lock = parseLockfile(readFileSync(join(root, "bun.lock"), "utf8"));
    expect(comparePackageAndLock(pkg, lock)).toEqual([]);
  });

  it("exits non-zero with an actionable message on drift", () => {
    const dir = fixtureDir(
      JSON.stringify({ dependencies: { commander: "^13.0.0" } }),
      JSON.stringify({ workspaces: { "": { dependencies: { commander: "^12.0.0" } } } }),
    );
    const res = spawnSync(
      process.execPath,
      ["run", join(process.cwd(), "scripts/check-lockfile.ts"), dir],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(1);
    expect(res.stdout + res.stderr).toContain("lockfile drift");
    expect(res.stdout + res.stderr).toContain("commander");
    expect(res.stdout + res.stderr).toContain("bun install");
  });

  it("formats mismatches with the field, name and both specifiers", () => {
    const text = formatMismatches([
      { field: "devDependencies", name: "vitest", pkg: "^4.1.12", lock: "^4.1.11" },
    ]);
    expect(text).toContain("devDependencies.vitest");
    expect(text).toContain("^4.1.12");
    expect(text).toContain("^4.1.11");
  });
});
