import { afterEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBuildCommands, type BuildCommandDeps } from "../../src/cli/build-commands";
import { initConfigPhase } from "../../src/core/bootstrap/config-phase";
import {
  buildAppliedEntry,
  buildEventLayers,
  buildRolledBackEntry,
  type BuildEvent,
} from "../../src/modules/build/events";
import type { BuildCatalog } from "../../src/modules/build";

/**
 * W-BC3 §7: события `build_applied`/`build_rolled_back` реально пишутся при
 * apply/rollback и boot, но не несут значений ключей (INV-BC-6/8).
 */
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-build-events-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CATALOG: BuildCatalog = {
  modules: [
    { name: "session", critical: true },
    { name: "execution", critical: false },
  ],
  tools: [],
  plugins: [],
  surfaces: ["repl"],
  bases: ["core-v1"],
  mmaVersion: "0.26.3",
};

function profileFile(dir: string): string {
  const path = join(dir, "config-profile.json");
  writeFileSync(
    path,
    JSON.stringify({
      profile: "corp-workstation",
      version: 1,
      layers: [
        {
          id: "corp-baseline",
          source: "managed://policy/corp-baseline",
          order: 100,
          values: { "security.network.allowLoopback": true, contextWindow: 65536 },
        },
      ],
    }),
  );
  return path;
}

interface Harness {
  events: BuildEvent[];
  lines: string[];
  deps: BuildCommandDeps;
}

function harness(configDir: string): Harness {
  const state: Harness = {
    events: [],
    lines: [],
    deps: undefined as unknown as BuildCommandDeps,
  };
  state.deps = {
    output: { line: (text) => state.lines.push(text), json: () => {} },
    fail: (message, code) => {
      throw new Error(`fail(${code ?? 1}): ${message}`);
    },
    setExitCode: () => {},
    catalog: CATALOG,
    manifestExists: () => false,
    readManifest: () => "",
    defaultManifestPath: (dir) => join(dir ?? process.cwd(), ".mma", "build.yaml"),
    configDir,
    recordEvent: (event) => {
      state.events.push(event);
      return "app";
    },
  };
  return state;
}

async function runBuild(args: string[], deps: BuildCommandDeps, dir: string): Promise<void> {
  const program = new Command();
  program.option("--json").option("-d, --dir <dir>");
  program.setOptionValue("dir", dir);
  buildBuildCommands(program, deps);
  await program.parseAsync(["build", ...args], { from: "user" });
}

describe("build events (W-BC3)", () => {
  it("apply and rollback emit typed events without values", async () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    const path = profileFile(projectDir);
    const h = harness(configDir);

    await runBuild(["apply", path], h.deps, projectDir);
    await runBuild(["rollback"], h.deps, projectDir);

    expect(h.events.map((e) => e.type)).toEqual(["build_applied", "build_rolled_back"]);
    const applied = h.events[0];
    expect(applied.source).toBe("core");
    expect(applied.edition).toBe("corp-workstation");
    expect(applied.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(applied.layers?.[0]).toMatchObject({ id: "corp-baseline", order: 100 });
    expect(applied.layers?.[0].fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);

    const serialized = JSON.stringify(h.events);
    expect(serialized).not.toContain("65536");
    expect(serialized).not.toContain("allowLoopback");
  });

  it("writes build_applied to app.jsonl when no session is active", async () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    const path = profileFile(projectDir);
    const h = harness(configDir);
    delete h.deps.recordEvent;

    await runBuild(["apply", path], h.deps, projectDir);

    const log = readFileSync(join(configDir, "logs", "app.jsonl"), "utf-8");
    expect(log).toContain('"type":"build_applied"');
    expect(log).not.toContain("65536");
  });

  it("boot profile application emits build_applied via app.jsonl", async () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    mkdirSync(join(projectDir, ".mma"), { recursive: true });
    writeFileSync(
      join(projectDir, ".mma", "config-profile.json"),
      JSON.stringify({
        profile: "boot-profile",
        version: 1,
        layers: [
          {
            id: "boot-layer",
            source: "project://.mma/config-profile.json",
            order: 10,
            values: { "security.network.allowLoopback": true },
          },
        ],
      }),
    );

    await initConfigPhase(configDir, projectDir, undefined, {
      wireAuditEgress: async () => {},
      syncManifest: () => ({ synced: false }),
    });

    const log = readFileSync(join(configDir, "logs", "app.jsonl"), "utf-8");
    expect(log).toContain('"type":"build_applied"');
    expect(log).toContain("boot-profile");
    expect(log).not.toContain("allowLoopback");
  });

  it("builders keep layer fingerprints and drop payload values", () => {
    const applied = buildAppliedEntry({
      edition: "e",
      revision: "sha256:a",
      previous: null,
      layers: buildEventLayers([
        {
          id: "l",
          source: "managed://x",
          origin: "managed",
          order: 1,
          values: { "security.network.allowLoopback": true },
        },
      ]),
    });
    expect(applied.type).toBe("build_applied");
    expect(applied.layers?.[0].fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(applied)).not.toContain("allowLoopback");

    const rolled = buildRolledBackEntry({ from: "sha256:a", to: "sha256:b", reason: "manual" });
    expect(rolled.reason).toBe("manual");
  });
});
