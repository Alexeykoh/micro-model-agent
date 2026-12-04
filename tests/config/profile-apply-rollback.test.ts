import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/config";
import { DEFAULTS } from "../../src/config/defaults";
import {
  applyConfigProfile,
  readProfileState,
  rollbackConfigProfile,
} from "../../src/config/profile-state";
import type { ConfigProfileLayer } from "../../src/config/profile-types";
import { applyConfigProfileAtBoot } from "../../src/modules/build/profile";

/**
 * W-BC1 apply/rollback живьём: реальные файлы только во временном каталоге
 * (`MMA_CONFIG_DIR`-стиль изоляции), эффекты — ровно один раз на границе.
 */

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-profile-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function layer(values: Record<string, unknown>): ConfigProfileLayer {
  return { id: "patch", source: "project://.mmrc", origin: "project", order: 0, values };
}

function load(configDir: string) {
  return loadConfig({ configDir, projectConfigPath: join(configDir, ".mmrc") }).config;
}

describe("config profile W-BC1: apply, snapshot and rollback", () => {
  it("applies once, persists, then rollback restores the previous snapshot", () => {
    const configDir = tempDir();
    const configPath = join(configDir, "config.json");
    const base = structuredClone(DEFAULTS);
    base.security.network.allowLoopback = false;
    base.contextWindow = 32768;

    let effectCalls = 0;
    const seen: string[] = [];
    const applied = applyConfigProfile({
      base,
      layers: [layer({ "security.network.allowLoopback": true, contextWindow: 65536 })],
      configDir,
      configPath,
      applyEffects: (effects) => {
        effectCalls += 1;
        seen.push(...effects);
      },
    });

    expect(applied.ok).toBe(true);
    expect(applied.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(effectCalls).toBe(1);
    expect(seen).toContain("provider.rebuild");
    expect(readProfileState(configDir)?.appliedRevision).toBe(applied.revision);

    const afterApply = load(configDir);
    expect(afterApply.security.network.allowLoopback).toBe(true);
    expect(afterApply.contextWindow).toBe(65536);

    let rollbackCalls = 0;
    const rolled = rollbackConfigProfile({
      config: afterApply,
      configDir,
      configPath,
      applyEffects: () => {
        rollbackCalls += 1;
      },
    });
    expect(rolled.ok).toBe(true);
    expect(rollbackCalls).toBe(1);
    expect(readProfileState(configDir)).toBeNull();

    const afterRollback = load(configDir);
    expect(afterRollback.security.network.allowLoopback).toBe(false);
    expect(afterRollback.contextWindow).toBe(32768);
  });

  it("refuses to roll back without a snapshot", () => {
    const configDir = tempDir();
    const result = rollbackConfigProfile({
      config: structuredClone(DEFAULTS),
      configDir,
      configPath: join(configDir, "config.json"),
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([]);
  });

  it("does not apply a profile with an invalid layer", () => {
    const configDir = tempDir();
    const result = applyConfigProfile({
      base: structuredClone(DEFAULTS),
      layers: [layer({ "no.such.key": true })],
      configDir,
      configPath: join(configDir, "config.json"),
    });
    expect(result.ok).toBe(false);
    expect(readProfileState(configDir)).toBeNull();
  });
});

describe("config profile W-BC1: boot seam", () => {
  it("applies a project config-profile.json before modules read the config", () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    mkdirSync(join(projectDir, ".mma"), { recursive: true });
    writeFileSync(
      join(projectDir, ".mma", "config-profile.json"),
      JSON.stringify({
        profile: "test-profile",
        version: 1,
        layers: [
          {
            id: "project-layer",
            source: "project://.mma/config-profile.json",
            order: 100,
            values: { "security.network.allowLoopback": true, locale: "ru" },
          },
        ],
      }),
    );
    const config = load(configDir);
    expect(config.security.network.allowLoopback).toBe(false);
    const boot = applyConfigProfileAtBoot(config, { configDir, projectDir });
    expect(boot.applied).toBe(true);
    expect(boot.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(config.security.network.allowLoopback).toBe(true);
    expect(config.locale).toBe("ru");
  });

  it("applies patches from a build manifest when there is no config-profile.json", () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    mkdirSync(join(projectDir, ".mma"), { recursive: true });
    writeFileSync(
      join(projectDir, ".mma", "build.yaml"),
      [
        "edition: test",
        "version: 0.26.1",
        "base: core-v1",
        "modules: {include: [], exclude: []}",
        "tools: {tags: [], deny: []}",
        "plugins: {bundles: [], allowlist: []}",
        "surfaces: []",
        "policy: {provider: local-file}",
        "patches:",
        "  - id: manifest-layer",
        "    source: project://.mma/build.yaml",
        "    order: 10",
        "    values:",
        "      security.network.allowLoopback: true",
      ].join("\n"),
    );
    const config = load(configDir);
    const boot = applyConfigProfileAtBoot(config, { configDir, projectDir });
    expect(boot.applied).toBe(true);
    expect(config.security.network.allowLoopback).toBe(true);
  });

  it("leaves the config byte-identical when there is no profile file", () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    const config = load(configDir);
    const before = JSON.stringify(config);
    const boot = applyConfigProfileAtBoot(config, { configDir, projectDir });
    expect(boot.applied).toBe(false);
    expect(JSON.stringify(config)).toBe(before);
  });

  it("fails closed on an invalid boot profile without changing the config", () => {
    const configDir = tempDir();
    const projectDir = tempDir();
    mkdirSync(join(projectDir, ".mma"), { recursive: true });
    writeFileSync(
      join(projectDir, ".mma", "config-profile.json"),
      JSON.stringify({ version: 1, layers: [{ id: "bad", source: "project://p", order: 0, values: { "no.such.key": 1 } }] }),
    );
    const config = load(configDir);
    expect(() => applyConfigProfileAtBoot(config, { configDir, projectDir })).toThrow(
      /config profile rejected/,
    );
    expect(config.security.network.allowLoopback).toBe(false);
  });
});
