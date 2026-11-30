// Guard: PUT /v1/host/plugins/:name/settings обязан сбрасывать кэш эффективных
// настроек в живом менеджере — иначе хуки WAR-раннера читают старые значения.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentResult } from "../../src/core/types";
import { PluginManager } from "../../src/modules/plugins/manager";
import { startAgentService } from "../../src/modules/service/module";
import type { AgentServiceState } from "../../src/modules/service/state";
import { httpJson } from "./http-client";
import { cleanupServiceDir, firstSessionId, makeServiceDeps, tempServiceDir } from "./harness";

class TrackingManager extends PluginManager {
  readonly invalidated: string[] = [];

  override invalidateSettings(name?: string): void {
    this.invalidated.push(name ?? "*");
    super.invalidateSettings(name);
  }
}

let dir: string;
let pluginDir: string;
let stop: (() => void) | undefined;
let base: string;
let state: AgentServiceState;
let plugins: TrackingManager;

beforeEach(async () => {
  dir = tempServiceDir();
  pluginDir = mkdtempSync(join(tmpdir(), "mma-svc-psettings-"));
  const svc = startAgentService(
    makeServiceDeps({
      dir,
      agent: {
        async run(): Promise<AgentResult> {
          return { success: true, text: "ok", iterationCount: 1 };
        },
        setPromptIO() {},
        shutdown() {},
      },
    }),
  );
  stop = svc.stop;
  state = svc.state;
  base = await svc.url;
  await firstSessionId(base);

  plugins = new TrackingManager();
  plugins.register({
    name: "greeter",
    path: join(pluginDir, "greeter.ts"),
    settingsSchema: [{ key: "greeting", type: "string", default: "hi" }],
  });
  state.deps.plugins = plugins;
});

afterEach(() => {
  stop?.();
  stop = undefined;
  cleanupServiceDir(dir);
  rmSync(pluginDir, { recursive: true, force: true });
});

describe("plugin settings over host wire", () => {
  it("PUT invalidates the manager's settings cache", async () => {
    const res = await httpJson(`${base}/v1/host/plugins/greeter/settings`, {
      method: "PUT",
      json: { values: { greeting: "yo" } },
    });

    expect(res.status).toBe(200);
    expect(plugins.invalidated).toEqual(["greeter"]);
  });
});
