import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { classifyErrors } from "../../../src/modules/lsp/error-classification";
import type { LspDiagnostic } from "../../../src/modules/lsp/types";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-error-class-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const diag = (message: string, code?: number | string): LspDiagnostic => ({
  severity: 1,
  message,
  code,
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
});

describe("classifyErrors", () => {
  it("suppresses alias errors whose target exists via tsconfig paths", () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    );
    const from = join(dir, "src", "a.ts");
    const result = classifyErrors(
      [diag('Cannot find module "@/lib/foo" or its corresponding type declarations.')],
      from,
      dir,
    );
    expect(result.hard).toEqual([]);
    expect(result.unverified).toEqual([]);
    expect(result.resolved).toHaveLength(1);
  });

  it("keeps an invalid path-mapped alias as a hard error", () => {
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
    const from = join(dir, "src", "a.ts");
    const result = classifyErrors(
      [diag('Cannot find module "@/lib/missing" or its corresponding type declarations.')],
      from,
      dir,
    );
    expect(result.hard).toHaveLength(1);
    expect(result.unverified).toEqual([]);
  });

  it("suppresses resolved baseUrl and custom path-alias imports like @/", () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@components/*": ["./src/lib/*"], "~@/*": ["./src/*"] },
        },
      }),
    );
    const from = join(dir, "src", "a.ts");
    const result = classifyErrors(
      [
        diag('Cannot find module "src/lib/foo" or its corresponding type declarations.'),
        diag('Cannot find module "@components/foo" or its corresponding type declarations.'),
        diag('Cannot find module "~@/lib/foo" or its corresponding type declarations.'),
      ],
      from,
      dir,
    );
    expect(result.hard).toEqual([]);
    expect(result.unverified).toEqual([]);
    expect(result.resolved).toHaveLength(3);
  });

  it("suppresses path aliases inherited through tsconfig extends", () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n");
    writeFileSync(
      join(dir, "tsconfig.base.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    );
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: "./tsconfig.base.json" }));
    const from = join(dir, "src", "a.ts");
    const result = classifyErrors(
      [diag('Cannot find module "@/lib/foo" or its corresponding type declarations.')],
      from,
      dir,
    );
    expect(result.hard).toEqual([]);
    expect(result.unverified).toEqual([]);
    expect(result.resolved).toHaveLength(1);
  });

  it("treats TS unused declarations as non-blocking advisory", () => {
    const result = classifyErrors(
      [
        diag("'useMemo' is declared but its value is never read.", 6133),
        diag("'exercise' is declared but its value is never read.", 6133),
      ],
      join(dir, "a.ts"),
      dir,
    );
    expect(result.hard).toEqual([]);
    expect(result.advisory).toHaveLength(2);
  });

  it("still classifies real type errors as hard", () => {
    const result = classifyErrors(
      [diag("Type 'string' is not assignable to type 'number'.")],
      join(dir, "a.ts"),
      dir,
    );
    expect(result.hard).toHaveLength(1);
  });
});
