/**
 * INV-15: сборка апдейтера и стартовый prune — best-effort, но их отказ раньше
 * был неотличим от «апдейтер выключен». Сигнал обязан дойти до `app.jsonl`
 * (`logSilent`), иначе разбор старта делается руками.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DEFAULTS } from "../../src/config/defaults";
import { createUpdater } from "../../src/modules/updater/factory";
import { pruneStaleVersions } from "../../src/modules/updater/versions";
import { UpdaterModule, type UpdateNotice } from "../../src/modules/updater/module";
import { Updater } from "../../src/modules/updater/checker";

const roots: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-updater-signal-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("updater signals", () => {
  it("reports an unreadable versions dir instead of returning silently", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "versions"), "not a directory");
    const degraded: string[] = [];

    const result = await pruneStaleVersions({
      root,
      onDegraded: (cause) => degraded.push(cause),
    });

    expect(result).toEqual({ removed: [], deferred: [] });
    expect(degraded).toHaveLength(1);
    expect(degraded[0]).toContain("versions dir unreadable");
  });

  it("writes updater.build when the factory cannot assemble the updater", () => {
    const logSilent = vi.fn();
    const updater = createUpdater({
      // Кривой конфиг: `module.start()` бросит внутри try — фабрика обязана
      // не упасть, а оставить след.
      config: null as unknown as typeof DEFAULTS.updater,
      entryPath: "entry.js",
      silent: { logSilent },
    });

    expect(updater).toBeUndefined();
    expect(logSilent).toHaveBeenCalledTimes(1);
    expect(logSilent.mock.calls[0][1]).toContain("updater.build");
    expect(logSilent.mock.calls[0][2]).toMatchObject({
      source: "module:updater",
      operation: "updater.build",
      kind: "failed",
    });
  });

  it("keeps a failed check out of the terminal and SSE, but in app.jsonl", async () => {
    // Офлайн/медленный манифест — нормальный старт: ни WARN, ни уведомления.
    const fetchImpl = vi.fn(async () => {
      throw new Error("The operation timed out");
    }) as unknown as typeof fetch;
    const warnings: string[] = [];
    const notices: UpdateNotice[] = [];
    const logSilent = vi.fn();
    const mod = new UpdaterModule(
      { enabled: true, autoInstall: false, intervalMs: 0 },
      new Updater("0.3.0", { fetchImpl }),
      { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
      (n) => notices.push(n),
      { logSilent },
    );

    await mod.runOnce();

    expect(warnings).toHaveLength(0);
    expect(notices).toHaveLength(0);
    expect(logSilent).toHaveBeenCalledTimes(1);
    const [level, msg, meta] = logSilent.mock.calls[0];
    expect(level).toBe("warn");
    expect(msg).toContain("timed out");
    expect(meta).toMatchObject({
      source: "module:updater",
      operation: "updater.check",
      kind: "degraded",
      cause: "The operation timed out",
    });
  });

  it("still warns when an update is available", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ version: "9.0.0", releasedAt: "", artifacts: {} }),
    })) as unknown as typeof fetch;
    const warnings: string[] = [];
    const logSilent = vi.fn();
    const mod = new UpdaterModule(
      { enabled: true, autoInstall: false, intervalMs: 0 },
      new Updater("0.3.0", { fetchImpl }),
      { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
      undefined,
      { logSilent },
    );

    await mod.runOnce();

    expect(warnings.join("\n")).toContain("9.0.0");
    expect(logSilent).not.toHaveBeenCalled();
  });
});
