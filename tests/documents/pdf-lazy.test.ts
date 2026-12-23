import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dir, "..", "..");

describe("pdf handler lazy pdfjs import", () => {
  it("importing pdf handler does not load pdfjs-dist", () => {
    const driverUrl = pathToFileURL(resolve(root, "src/modules/documents/handlers/pdf.ts")).href;
    const code = [
      `await import(${JSON.stringify(driverUrl)});`,
      'const { createRequire } = await import("node:module");',
      "const req = createRequire(import.meta.url);",
      'const loaded = Object.keys(req.cache).filter((k) => k.includes("pdfjs-dist"));',
      "console.log(loaded.length);",
    ].join(" ");
    const res = spawnSync(process.execPath, ["-e", code], {
      cwd: root,
      encoding: "utf8",
      timeout: 20000,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout.trim()).toBe("0");
  }, 30000);
});
