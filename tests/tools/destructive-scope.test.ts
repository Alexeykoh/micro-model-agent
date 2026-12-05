/**
 * Destructive scope (спека 2026-12-05-destructive-scope-guard): удаление и
 * перемещение только по named-path текущего хода, approve или touched-пути.
 * Тест держит главное: путь вне scope не доходит до хендлера.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { ApprovalStore } from "../../src/core/approvals";
import { ToolExecutor } from "../../src/tools/executor";
import { ToolRegistry } from "../../src/tools/registry";
import { safeResolvePath } from "../../src/tools/path-utils";
import {
  addDestructivePathsFromText,
  beginDestructiveScope,
  checkDestructiveScope,
  markDestructiveTouched,
} from "../../src/tools/destructive-scope";
import type { ToolCall, ToolContext, ToolDefinition } from "../../src/tools/types";

let baseDir: string;

beforeEach(() => {
  baseDir = mkdtempSync(join(tmpdir(), "mma-destructive-"));
});
afterEach(() => rmSync(baseDir, { recursive: true, force: true }));

function makeCtx(): ToolContext {
  return {
    baseDir,
    config: { security: { paths: { enabled: true, denied: [], allowed: [] } } },
    logger: {
      info: () => {},
      error: () => {},
      warn: () => {},
      debug: () => {},
      logToolCall: () => {},
      logToolOutput: () => {},
    },
    approvals: new ApprovalStore(),
    destructiveScope: { named: new Set<string>(), touched: new Set<string>() },
  } as unknown as ToolContext;
}

function register(name: string, pathArgs: string[]) {
  const handler = vi.fn(async () => ({ success: true, output: "ok" }));
  const def: ToolDefinition = {
    name,
    description: name,
    parameters: {
      type: "object",
      properties: Object.fromEntries(pathArgs.map((a) => [a, { type: "string" }])),
      required: pathArgs,
    },
    security: { caps: [{ fs: "write" }], pathArgs },
    handler,
  };
  const registry = new ToolRegistry();
  registry.register(def, "core");
  return { registry, handler, tool: registry.get(name)! };
}

const call = (name: string, args: Record<string, unknown>, id = "call-1"): ToolCall => ({
  id,
  name,
  arguments: args,
});

describe("destructive scope: named-path", () => {
  it("разрешает путь, названный пользователем, и блокирует соседний", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "удали `backend/foo.log`");

    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/foo.log" }))).toBeNull();
    const blocked = checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/bar.log" }));
    expect(blocked?.blocked).toBe(true);
    expect(blocked?.output).toContain("backend/bar.log");
  });

  it("named-папка открывает своё содержимое", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "удали backend/tmp");

    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/tmp/a.txt" }))).toBeNull();
  });

  it("move требует обе стороны", () => {
    const ctx = makeCtx();
    const { tool } = register("move_file", ["from", "to"]);
    beginDestructiveScope(ctx, "перемести backend/a.txt в backend/b.txt");

    expect(checkDestructiveScope(ctx, tool, call("move_file", { from: "backend/a.txt", to: "backend/b.txt" }))).toBeNull();

    beginDestructiveScope(ctx, "перемести backend/a.txt");
    const blocked = checkDestructiveScope(ctx, tool, call("move_file", { from: "backend/a.txt", to: "other/b.txt" }));
    expect(blocked?.blocked).toBe(true);
  });
});

describe("destructive scope: question/touched/approve/allowlist", () => {
  it("явный путь в ответе question расширяет scope, «убери мусор» — нет", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "удали `backend/missing.txt`");

    addDestructivePathsFromText(ctx, "Убрать другой мусор");
    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/other.log" }))?.blocked).toBe(true);

    addDestructivePathsFromText(ctx, "удали `backend/other.log`");
    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/other.log" }))).toBeNull();
  });

  it("touched: файл, созданный агентом в этом ходе, можно удалить; прочитанный — нет", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "наведи порядок");

    markDestructiveTouched(ctx, "read_file", call("read_file", { path: "backend/read.txt" }));
    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/read.txt" }))?.blocked).toBe(true);

    markDestructiveTouched(ctx, "write_file", call("write_file", { path: "backend/new.txt" }));
    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/new.txt" }))).toBeNull();
  });

  it("approve(path) разрешает удаление", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "наведи порядок");
    ctx.approvals!.grant(safeResolvePath(baseDir, "backend/approved.log"), "delete");

    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/approved.log" }))).toBeNull();
  });

  it("writePathAllowlist разрешает путь без named-path", () => {
    const ctx = makeCtx();
    const { tool } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "наведи порядок");
    ctx.writePathAllowlist = [join(baseDir, "backend", "allowed.log")];

    expect(checkDestructiveScope(ctx, tool, call("delete_file", { path: "backend/allowed.log" }))).toBeNull();
  });
});

describe("destructive scope в ToolExecutor", () => {
  it("не вызывает хендлер для пути вне scope", async () => {
    const ctx = makeCtx();
    const { registry, handler } = register("delete_file", ["path"]);
    beginDestructiveScope(ctx, "удали `backend/foo.log`");
    const ex = new ToolExecutor(registry, ctx, { getAllPlugins: () => [] });

    const blocked = await ex.execute(call("delete_file", { path: "backend/bar.log" }));
    expect(blocked.success).toBe(false);
    expect(blocked.blocked).toBe(true);
    expect(handler).not.toHaveBeenCalled();

    const ok = await ex.execute(call("delete_file", { path: "backend/foo.log" }, "call-2"));
    expect(ok.success).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });
});
