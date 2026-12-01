import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  importsExistingModule,
  moduleSpecifierOf,
} from "../../../src/modules/lsp/import-resolution";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-import-res-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("moduleSpecifierOf", () => {
  it("extracts the module from pyright, tsserver and mypy messages", () => {
    expect(moduleSpecifierOf('Import "app.models.base" could not be resolved')).toBe(
      "app.models.base",
    );
    expect(moduleSpecifierOf('Cannot find module "./util"')).toBe("./util");
    expect(
      moduleSpecifierOf('Cannot find implementation or library stub for module named "x"'),
    ).toBe("x");
  });

  it("returns null for non-import diagnostics", () => {
    expect(moduleSpecifierOf("Type 'str' is not assignable to type 'int'")).toBeNull();
  });
});

describe("importsExistingModule", () => {
  it("resolves an absolute Python import from the project root", () => {
    mkdirSync(join(dir, "app", "models"), { recursive: true });
    writeFileSync(join(dir, "app", "models", "base.py"), "class Base:\n    pass\n");
    const from = join(dir, "app", "models", "users.py");
    expect(importsExistingModule('Import "app.models.base" could not be resolved', from, dir)).toBe(
      true,
    );
  });

  it("resolves a relative Python import from the file's directory", () => {
    writeFileSync(join(dir, "base.py"), "class Base:\n    pass\n");
    const from = join(dir, "users.py");
    expect(importsExistingModule('Import ".base" could not be resolved', from, dir)).toBe(true);
  });

  it("resolves a relative TypeScript import", () => {
    writeFileSync(join(dir, "util.ts"), "export const x = 1;\n");
    const from = join(dir, "main.ts");
    expect(importsExistingModule('Cannot find module "./util"', from, dir)).toBe(true);
  });

  it("does not resolve a module that is absent on disk", () => {
    const from = join(dir, "users.py");
    expect(importsExistingModule('Import "app.models.missing" could not be resolved', from, dir)).toBe(
      false,
    );
  });
});
