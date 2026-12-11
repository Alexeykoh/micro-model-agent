import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { grepTool } from "../../src/tools/grep-tool";
import type { ToolContext } from "../../src/tools/types";

/**
 * `grep` без `path` ищет от baseDir: выдача обязана фильтроваться по scope,
 * denied и protected, иначе субагент читает чужие файлы (аудит W2).
 */
const root = mkdtempSync(join(tmpdir(), "mma-grep-scope-"));
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(root, "secrets"), { recursive: true });
writeFileSync(join(root, "src", "app.ts"), "const needle = 1;\n", "utf-8");
writeFileSync(join(root, "secrets", "key.txt"), "needle in secret\n", "utf-8");
writeFileSync(join(root, ".env"), "NEEDLE=1\n", "utf-8");

function makeCtx(extra: Partial<ToolContext> = {}): ToolContext {
  return {
    baseDir: root,
    config: { tools: { grepEngine: "js" }, security: { paths: { enabled: true, denied: [], allowed: [] } } },
    logger: { info: () => {}, error: () => {} },
    ...extra,
  } as unknown as ToolContext;
}

describe("grep: фильтр выдачи без path (W2)", () => {
  it("не отдаёт результаты вне scope субагента и из защищённых путей", async () => {
    const ctx = makeCtx({ scope: { allowed_files: ["src"], read_only_files: [] } });
    const res = await grepTool.handler(ctx, { pattern: "needle" });
    expect(res.success).toBe(true);
    expect(res.output).toContain("app.ts");
    expect(res.output).not.toContain("secrets");
    expect(res.output).not.toContain(".env");
  });

  it("не отдаёт результаты из denied-паттерна", async () => {
    const ctx = makeCtx({
      config: {
        tools: { grepEngine: "js" },
        security: { paths: { enabled: true, denied: ["secrets/**"], allowed: [] } },
      },
    } as unknown as Partial<ToolContext>);
    const res = await grepTool.handler(ctx, { pattern: "needle" });
    expect(res.success).toBe(true);
    expect(res.output).not.toContain("secrets");
    expect(res.output).toContain("app.ts");
  });

  it("сообщает о скрытых совпадениях, а не молчит", async () => {
    const ctx = makeCtx({ scope: { allowed_files: ["secrets"], read_only_files: [] } });
    const res = await grepTool.handler(ctx, { pattern: "needle" });
    expect(res.output).toContain("hidden by scope/security");
  });
});
