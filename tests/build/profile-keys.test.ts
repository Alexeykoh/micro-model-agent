import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyConfigProfileAtBoot } from "../../src/modules/build";
import { registerModuleConfigKeysAtBoot } from "../../src/modules/build/profile-keys";
import { __clearRegisteredConfigKeys } from "../../src/config/module-keys";
import {
  EXECUTION_CONFIG_KEYS,
  executionModuleDef,
} from "../../src/modules/execution/lifecycle";
import { resolveConfigKey } from "../../src/config/registry";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-profile-keys-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  __clearRegisteredConfigKeys();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("config profile sees module-declared keys at boot", () => {
  it("registers module keys before resolving the profile", () => {
    registerModuleConfigKeysAtBoot();
    expect(resolveConfigKey("execution.autoAdvance")?.key).toBe("execution.autoAdvance");
  });

  it("applies a module key from a project profile", () => {
    const project = tempDir();
    const configDir = tempDir();
    mkdirSync(join(project, ".mma"), { recursive: true });
    writeFileSync(
      join(project, ".mma", "config-profile.json"),
      JSON.stringify({
        profile: "test",
        version: 1,
        layers: [
          {
            id: "module-keys",
            source: "project://profile",
            order: 10,
            values: { "execution.autoAdvance": false },
          },
        ],
      }),
    );
    const config = structuredClone(DEFAULTS) as AppConfig;
    const result = applyConfigProfileAtBoot(config, { configDir, projectDir: project });
    expect(result.applied).toBe(true);
    expect(config.execution?.autoAdvance).toBe(false);
  });

  it("boot catalog matches executionModuleDef.configKeys()", () => {
    const def = executionModuleDef({} as never);
    expect(def.configKeys?.().map((key) => key.key)).toEqual(
      EXECUTION_CONFIG_KEYS.map((key) => key.key),
    );
  });
});
