// Сигнал деградации поиска на уровне runtime: штатные пропуски и капы не
// должны выглядеть отказами чтения. ФС здесь не подменяется — проверяем реальный
// обход временного workspace. Отказы ФС проверяет webui-file-search-errors.
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAX_SEARCH_FILE_BYTES, searchWorkspace } from "../src/runtime/file-search";

const roots: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-search-degradation-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("searchWorkspace: честный сигнал деградации", () => {
  it("обычный поиск отдаёт совпадения и readErrors === 0", async () => {
    const ws = workspace();
    writeFileSync(join(ws, "note.txt"), "a needle here\n");
    const result = await searchWorkspace(ws, "needle");
    expect(result.results).toEqual([
      { kind: "content", path: "note.txt", line: 1, text: "a needle here" },
    ]);
    expect(result.readErrors).toBe(0);
    expect(result.readErrorCode).toBeUndefined();
  });

  it("игноры, защита, бинарные и крупные файлы — пропуски, а не ошибки", async () => {
    const ws = workspace();
    for (const dir of ["dist", "node_modules", ".git"]) {
      mkdirSync(join(ws, dir));
      writeFileSync(join(ws, dir, "needle.txt"), "needle");
    }
    writeFileSync(join(ws, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(ws, "ignored.txt"), "needle");
    writeFileSync(join(ws, "bun.lock"), "needle");
    writeFileSync(join(ws, ".env"), "needle");
    writeFileSync(join(ws, "secret.key"), "needle");
    writeFileSync(join(ws, "blob.bin"), Buffer.from("needle\u0000binary", "utf8"));
    writeFileSync(join(ws, "tsconfig.tsbuildinfo"), '{"needle":true}');
    const big = Buffer.alloc(MAX_SEARCH_FILE_BYTES + 1, 0x61);
    big.write("needle", 0, "utf8");
    writeFileSync(join(ws, "big.txt"), big);
    writeFileSync(join(ws, "keep.txt"), "needle");
    const result = await searchWorkspace(ws, "needle");
    expect(result.results.map((h) => h.path)).toEqual(["keep.txt"]);
    expect(result.readErrors).toBe(0);
    expect(result.readErrorCode).toBeUndefined();
  });

  it("names=1 не читает файлы и не регистрирует деградацию", async () => {
    const ws = workspace();
    writeFileSync(join(ws, "needle.ts"), "unrelated\n");
    const result = await searchWorkspace(ws, "needle", [], { namesOnly: true });
    expect(result.results).toEqual([{ kind: "path", path: "needle.ts" }]);
    expect(result.scanned).toBe(0);
    expect(result.readErrors).toBe(0);
  });

  it("упор в кап результатов — truncated, но не ошибка чтения", async () => {
    const ws = workspace();
    writeFileSync(join(ws, "many.txt"), Array.from({ length: 5 }, (_, i) => `needle ${i}`).join("\n"));
    const result = await searchWorkspace(ws, "needle", [], { maxResults: 2 });
    expect(result.results).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.readErrors).toBe(0);
  });

  it("упор в кап файлов — truncated, но не ошибка чтения", async () => {
    const ws = workspace();
    writeFileSync(join(ws, "a.txt"), "needle");
    writeFileSync(join(ws, "b.txt"), "needle");
    const result = await searchWorkspace(ws, "needle", [], { maxFiles: 1 });
    expect(result.truncated).toBe(true);
    expect(result.readErrors).toBe(0);
  });
});
