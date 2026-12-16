import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  importsExistingModule,
  moduleResolutionOutcome,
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

  it("resolves @/ alias via tsconfig paths (JSONC comments/trailing commas)", () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.json"),
      `{
        // alias config
        "compilerOptions": {
          "paths": { "@/*": ["./src/*"], },
        },
      }`,
    );
    const from = join(dir, "src", "main.ts");
    expect(importsExistingModule('Cannot find module "@/lib/foo"', from, dir)).toBe(true);
    expect(moduleResolutionOutcome('Cannot find module "@/lib/foo"', from, dir)).toBe("existing");
    expect(moduleResolutionOutcome('Cannot find module "@/lib/missing"', from, dir)).toBe("missing");
  });

  it("follows tsconfig project references for paths", () => {
    mkdirSync(join(dir, "frontend", "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "frontend", "src", "lib", "bar.ts"), "export const bar = 2;\n");
    writeFileSync(
      join(dir, "frontend", "tsconfig.json"),
      JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }),
    );
    writeFileSync(
      join(dir, "frontend", "tsconfig.app.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    );
    const from = join(dir, "frontend", "src", "page.tsx");
    expect(importsExistingModule('Cannot find module "@/lib/bar"', from, join(dir, "frontend"))).toBe(true);
  });

  it("follows tsconfig extends for paths (relative and node_modules)", () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.base.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"], "#lib/*": ["./src/lib/*"] } } }),
    );
    mkdirSync(join(dir, "node_modules", "shared-config"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules", "shared-config", "base.json"),
      JSON.stringify({
        compilerOptions: { baseUrl: "../..", paths: { "@components/*": ["./src/lib/*"] } },
      }),
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ extends: ["./tsconfig.base.json", "shared-config/base"], compilerOptions: {} }),
    );
    const from = join(dir, "src", "main.ts");
    expect(moduleResolutionOutcome('Cannot find module "@/lib/foo"', from, dir)).toBe("existing");
    expect(moduleResolutionOutcome('Cannot find module "@components/foo"', from, dir)).toBe(
      "existing",
    );
  });

  it("resolves ~/ alias via baseUrl and leaves unmapped bare aliases unknown", () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "util.ts"), "export const u = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: {} } }),
    );
    const from = join(dir, "src", "main.ts");
    expect(importsExistingModule('Cannot find module "src/util"', from, dir)).toBe(true);
    expect(
      moduleResolutionOutcome('Cannot find module "@vendor/x"', from, dir),
    ).toBe("unknown");
  });
});
