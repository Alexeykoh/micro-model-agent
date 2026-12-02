/**
 * Гейт W-BC4: edition-поставка воспроизводима, а staged core-only артефакт
 * запускается и видит свой `edition.json`. Проверяется тот же smoke, что у
 * обычного релиза: `build describe --json` + `--version`, плюс fail closed на
 * неизвестный модуль и подменённый digest.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBuildCatalog, loadEditionSetsAtBoot, readEditionArtifact } from "../../src/modules/build";
import { stageEdition } from "../../scripts/stage-edition";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const PKG_VERSION = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version as string;
const CATALOG = defaultBuildCatalog();
const CORE_ONLY_MANIFEST = join(REPO_ROOT, "editions", "core-only.yaml");

let workDir = "";
let distDir = "";
let ws = "";
let configDir = "";
let outA = "";
let outB = "";

function runBun(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    windowsHide: true,
  });
}

function buildBundle(): void {
  distDir = join(workDir, "dist");
  mkdirSync(join(distDir, "assets"), { recursive: true });
  const result = runBun([
    "build",
    join(REPO_ROOT, "src", "cli", "main.ts"),
    "--outfile",
    join(distDir, "main.js"),
    "--target",
    "node",
    "--format",
    "esm",
    "--packages",
    "external",
  ]);
  if (result.status !== 0) {
    throw new Error(`bun build failed: ${result.stderr || result.stdout}`);
  }
}

beforeAll(async () => {
  process.env.RELEASE_SKIP_NODE_MODULES = "1";
  process.env.RELEASE_SKIP_RUNTIME = "1";
  mkdirSync(join(REPO_ROOT, "tmp"), { recursive: true });
  workDir = mkdtempSync(join(REPO_ROOT, "tmp", "edition-"));
  ws = join(workDir, "workspace");
  configDir = join(workDir, "config");
  mkdirSync(ws, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  buildBundle();
  outA = join(workDir, "out-a");
  outB = join(workDir, "out-b");
  await stageEdition({ manifestPath: CORE_ONLY_MANIFEST, outDir: outA, distDir });
  await stageEdition({ manifestPath: CORE_ONLY_MANIFEST, outDir: outB, distDir });
});

afterAll(() => {
  delete process.env.RELEASE_SKIP_NODE_MODULES;
  delete process.env.RELEASE_SKIP_RUNTIME;
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe("edition release W-BC4: artifact shape and reproducibility", () => {
  it("writes a validated edition.json with resolved sets next to app/main.js", () => {
    const artifactPath = join(outA, "edition.json");
    expect(existsSync(artifactPath)).toBe(true);
    const artifact = readEditionArtifact(artifactPath);
    expect(artifact.edition).toBe("core-only");
    expect(artifact.base).toBe("core-v1");
    expect(artifact.revision).toMatch(/^sha256:/);
    expect(artifact.digest).toMatch(/^sha256:/);
    expect(artifact.sets.modules).toEqual(["execution", "session"]);
    expect(artifact.sets.tools.length).toBeLessThan(CATALOG.tools.length);
    expect(artifact.sets.plugins).toEqual(["notify"]);
  });

  it("two runs on the same input produce the same digest and same edition.json", () => {
    const a = readEditionArtifact(join(outA, "edition.json"));
    const b = readEditionArtifact(join(outB, "edition.json"));
    expect(b.digest).toBe(a.digest);
    expect(b.revision).toBe(a.revision);
    expect(readFileSync(join(outB, "edition.json"), "utf8")).toBe(
      readFileSync(join(outA, "edition.json"), "utf8"),
    );
  });

  it("boot uses the staged edition.json and activates fewer modules/tools", () => {
    const sets = loadEditionSetsAtBoot({
      configDir,
      projectDir: ws,
      bundledJson: join(outA, "edition.json"),
    });
    expect(sets).not.toBeNull();
    expect(sets?.modules).toEqual(["execution", "session"]);
    expect(sets?.modules.length).toBeLessThan(CATALOG.modules.length);
    expect(sets?.tools.length).toBeGreaterThan(0);
    expect(sets?.tools.length).toBeLessThan(CATALOG.tools.length);
  });

  it("a tampered digest fails closed", () => {
    const original = JSON.parse(readFileSync(join(outA, "edition.json"), "utf8")) as {
      digest: string;
    };
    const broken = join(workDir, "broken-edition.json");
    writeFileSync(broken, `${JSON.stringify({ ...original, digest: "sha256:deadbeef" })}\n`);
    expect(() => readEditionArtifact(broken)).toThrow(/digest mismatch/);
  });
});

describe("edition release W-BC4: staged artifact runs", () => {
  it("build describe --json reports the bundled edition", () => {
    const result = runBun([join(outA, "app", "main.js"), "-d", ws, "build", "describe", "--json"], {
      ...process.env,
      MMA_CONFIG_DIR: configDir,
    });
    expect(result.status, result.stderr).toBe(0);
    const view = JSON.parse(result.stdout) as {
      active: boolean;
      edition: string | null;
      resolved?: { modules: string[]; tools: string[] };
    };
    expect(view.active).toBe(true);
    expect(view.edition).toBe("core-only");
    expect(view.resolved?.modules).toEqual(["execution", "session"]);
    expect(view.resolved?.modules.length).toBeLessThan(CATALOG.modules.length);
    expect(view.resolved?.tools.length).toBeLessThan(CATALOG.tools.length);
  });

  it("--version passes the same gate as a normal artifact", () => {
    const result = runBun([join(outA, "app", "main.js"), "--version"], {
      ...process.env,
      MMA_CONFIG_DIR: configDir,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(PKG_VERSION);
  });
});

describe("edition release W-BC4: fail closed", () => {
  it("an unknown module is rejected before anything is staged", async () => {
    const bad = join(workDir, "bad.yaml");
    writeFileSync(
      bad,
      [
        "edition: bad-edition",
        `version: ${PKG_VERSION}`,
        "base: core-v1",
        "modules:",
        "  include: [execution, session, ghost]",
        "  exclude: []",
        "tools:",
        "  tags: []",
        "  deny: []",
        "plugins:",
        "  bundles: []",
        "  allowlist: []",
        "patches: []",
        "surfaces: [repl]",
        "policy:",
        "  provider: local-file",
        "  ref: null",
      ].join("\n"),
    );
    const out = join(workDir, "bad-out");
    await expect(
      stageEdition({ manifestPath: bad, outDir: out, distDir }),
    ).rejects.toThrow(/unknown module/);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(out, "edition.json"))).toBe(false);
  });
});
