import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stageEdition } from "../../scripts/stage-edition";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const MANIFEST = join(REPO_ROOT, "editions", "core-only.yaml");

let workDir = "";

beforeAll(() => {
  process.env.RELEASE_SKIP_NODE_MODULES = "1";
  process.env.RELEASE_SKIP_RUNTIME = "1";
  mkdirSync(join(REPO_ROOT, "tmp"), { recursive: true });
  workDir = mkdtempSync(join(REPO_ROOT, "tmp", "stage-edition-"));
});

afterAll(() => {
  delete process.env.RELEASE_SKIP_NODE_MODULES;
  delete process.env.RELEASE_SKIP_RUNTIME;
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe("stage-edition: staging → swap → cleanup", () => {
  it("keeps the previous artifact when a new build fails before the swap", async () => {
    const outDir = join(workDir, "edition");
    const marker = join(outDir, "previous-edition.txt");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(marker, "keep me");

    await expect(
      stageEdition({
        manifestPath: MANIFEST,
        outDir,
        distDir: join(workDir, "missing-dist"),
      }),
    ).rejects.toThrow();

    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe("keep me");
    expect(existsSync(`${outDir}.staging`)).toBe(false);
    expect(existsSync(`${outDir}.old`)).toBe(false);
  });
});
