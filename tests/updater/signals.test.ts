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
});
