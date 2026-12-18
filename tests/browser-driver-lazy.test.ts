import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dir, "..");

/**
 * Регрессия запуска: статический `import "playwright"` в driver.ts попадал
 * в bundle как топ-уровневый импорт и грузил playwright-core (~0.8–0.9 с)
 * даже при `mma --version`. Модуль драйвера не должен трогать playwright
 * до фактического запуска браузера.
 */
describe("browser driver lazy playwright import", () => {
  const playwrightLoadedInFreshProcess = (prelude: string): string => {
    const code = [
      prelude,
      'const { createRequire } = await import("node:module");',
      "const req = createRequire(import.meta.url);",
      'const loaded = Object.keys(req.cache).filter((k) => k.includes("playwright"));',
      "console.log(loaded.length);",
    ].join(" ");
    const res = spawnSync(process.execPath, ["-e", code], {
      cwd: root,
      encoding: "utf8",
      timeout: 20000,
    });
    expect(res.status, res.stderr).toBe(0);
    return res.stdout.trim();
  };

  it("importing driver module does not load playwright", () => {
    const driverUrl = pathToFileURL(resolve(root, "src/modules/browser/driver.ts")).href;
    const loaded = playwrightLoadedInFreshProcess(`await import(${JSON.stringify(driverUrl)});`);
    expect(loaded).toBe("0");
  }, 30000);

  it("startup preflight check does not load playwright", () => {
    const preflightUrl = pathToFileURL(
      resolve(root, "src/modules/browser/preflight.ts"),
    ).href;
    const loaded = playwrightLoadedInFreshProcess(
      `const { isChromiumInstalled } = await import(${JSON.stringify(preflightUrl)}); await isChromiumInstalled();`,
    );
    expect(loaded).toBe("0");
  }, 30000);
});
