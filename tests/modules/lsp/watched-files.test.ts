import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { FakeLspServer, spawnOf, parseWire } from "../../helpers/fake-lsp-server";
import { LspConnection } from "../../../src/modules/lsp/connection";
import { LspConnectionPool } from "../../../src/modules/lsp/pool";
import { buildClientCapabilities } from "../../../src/modules/lsp/capabilities";
import type { LspDiagnostic, LspServerConfig } from "../../../src/modules/lsp/types";
import { runPreWriteCheck, runWriteCheck, type WriteCheckDeps } from "../../../src/modules/lsp/write-check";
import type { LspClient } from "../../../src/modules/lsp/client";
import type { ToolCall, ToolContext, ToolResult } from "../../../src/tools/types";

const SERVER: LspServerConfig = { command: "fake", args: [] };

describe("workspace/didChangeWatchedFiles", () => {
  it("connection sends a watched-file change with the file URI and type", async () => {
    const server = new FakeLspServer();
    const conn = new LspConnection("typescript", "/repo", SERVER, {
      spawn: spawnOf(server),
      resolveLaunch: (config) => ({ command: config.command, args: config.args ?? [] }),
    });
    await conn.open();
    conn.notifyWatchedFile("/repo/src/new.ts", 1);

    const notification = parseWire(server.written).find(
      (m) => m.method === "workspace/didChangeWatchedFiles",
    );
    expect(notification?.params).toEqual({
      changes: [{ uri: "file:///repo/src/new.ts", type: 1 }],
    });
    await conn.shutdown();
  });

  it("connection ignores the notification when it is not open", () => {
    const server = new FakeLspServer();
    const conn = new LspConnection("typescript", "/repo", SERVER, {
      spawn: spawnOf(server),
      resolveLaunch: (config) => ({ command: config.command, args: config.args ?? [] }),
    });
    conn.notifyWatchedFile("/repo/src/new.ts", 1);
    expect(parseWire(server.written)).toEqual([]);
  });

  it("watched-file notification invalidates cached diagnostics of open documents", async () => {
    const server = new FakeLspServer();
    const conn = new LspConnection("typescript", "/repo", SERVER, {
      spawn: spawnOf(server),
      resolveLaunch: (config) => ({ command: config.command, args: config.args ?? [] }),
    });
    await conn.open();
    const uri = conn.syncDocument("/repo/src/a.ts", "const a = 1;");
    server.writeToClient({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        diagnostics: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            severity: 1,
            message: "Cannot find module '@/lib/foo'",
          },
        ],
      },
    });
    expect((await conn.diagnosticsFor(uri, 500))?.length).toBe(1);

    conn.notifyWatchedFile("/repo/src/new.ts", 1);
    const pending = conn.diagnosticsFor(uri, 500);
    await new Promise((r) => setTimeout(r, 40));
    server.writeToClient({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics: [] },
    });
    expect(await pending).toEqual([]);
    await conn.shutdown();
  });

  it("pool notifies only connections whose root contains the file", async () => {
    const server = new FakeLspServer();
    const pool = new LspConnectionPool({
      spawn: spawnOf(server),
      resolveLaunch: (config) => ({ command: config.command, args: config.args ?? [] }),
    });
    await pool.acquire("typescript", SERVER, "/repo");

    expect(pool.notifyWatchedFile("/repo/src/new.ts", 1)).toBe(1);
    expect(pool.notifyWatchedFile("/elsewhere/new.ts", 1)).toBe(0);
    const sent = parseWire(server.written).filter(
      (m) => m.method === "workspace/didChangeWatchedFiles",
    );
    expect(sent).toHaveLength(1);
    await pool.dispose();
  });

  it("client capabilities advertise dynamic watched-file registration", () => {
    const caps = buildClientCapabilities() as {
      workspace: { didChangeWatchedFiles: { dynamicRegistration: boolean } };
    };
    expect(caps.workspace.didChangeWatchedFiles.dynamicRegistration).toBe(true);
  });
});

describe("post-write watched-file notification", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mma-watched-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function deps(notice: Array<{ path: string; type: number }>): WriteCheckDeps {
    const client = {
      isWarm: () => true,
      warmup: async () => {},
      checkFile: async () => ({ diagnostics: [], inconclusive: false }),
      notifyWatchedFile: (path: string, type: 1 | 2 | 3) => {
        notice.push({ path, type });
        return 1;
      },
    } as unknown as LspClient;
    return {
      config: { enabled: true, timeout: 100, servers: { typescript: { command: "tsc" } } },
      client,
      health: {
        isDisabled: () => false,
        reset: () => {},
        warn: () => {},
        warmInBackground: () => {},
        recordFailure: () => ({ blocked: false, retryInMs: 0, text: "" }),
      } as unknown as WriteCheckDeps["health"],
      logger: null,
      log: () => {},
      existedBefore: new Map<string, boolean>(),
    };
  }

  const ctx = () => ({ baseDir: dir }) as ToolContext;
  const result = { success: true, output: "" } as ToolResult;

  it("marks a new write_file as Created, an edit as Changed", async () => {
    const notice: Array<{ path: string; type: number }> = [];
    const d = deps(notice);
    const target = join(dir, "a.ts");

    d.existedBefore?.set(target, false);
    writeFileSync(target, "const a = 1;\n");
    const write = { id: "c1", name: "write_file", arguments: { path: "a.ts", content: "x" } } as ToolCall;
    await runWriteCheck(d, ctx(), write, result);
    expect(notice).toEqual([{ path: target, type: 1 }]);

    const existing = join(dir, "b.ts");
    writeFileSync(existing, "const b = 1;\n");
    d.existedBefore?.set(existing, true);
    const edit = {
      id: "c2",
      name: "edit_file",
      arguments: { path: "b.ts", old: "1", new: "2" },
    } as ToolCall;
    await runWriteCheck(d, ctx(), edit, result);
    expect(notice[notice.length - 1]).toEqual({ path: existing, type: 2 });
  });

  it("does not notify when the write failed", async () => {
    const notice: Array<{ path: string; type: number }> = [];
    const d = deps(notice);
    const target = join(dir, "a.ts");
    writeFileSync(target, "const a = 1;\n");
    d.existedBefore?.set(target, false);
    const write = { id: "c1", name: "write_file", arguments: { path: "a.ts", content: "x" } } as ToolCall;
    await runWriteCheck(d, ctx(), write, { success: false, output: "nope" } as ToolResult);
    expect(notice).toEqual([]);
  });
});

describe("pre-write gate and unresolved imports", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mma-import-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function deps(message: string): WriteCheckDeps {
    const diagnostic: LspDiagnostic = {
      severity: 1,
      message,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    };
    const client = {
      isWarm: () => true,
      warmup: async () => {},
      checkContent: async () => ({ diagnostics: [diagnostic], inconclusive: false }),
    } as unknown as LspClient;
    return {
      config: { enabled: true, timeout: 100, servers: { python: { command: "pyright" } } },
      client,
      health: {
        isDisabled: () => false,
        reset: () => {},
        warn: () => {},
        warmInBackground: () => {},
      } as unknown as WriteCheckDeps["health"],
      logger: null,
      log: () => {},
    };
  }

  const call = (content: string): ToolCall =>
    ({ id: "c1", name: "write_file", arguments: { path: "a.py", content } }) as ToolCall;
  const ctx = () => ({ baseDir: dir }) as ToolContext;

  it("allows an unresolved import whose module exists on disk", async () => {
    writeFileSync(join(dir, "a.py"), "x = 1\n");
    writeFileSync(join(dir, "base.py"), "class Base:\n    pass\n");
    const msg = await runPreWriteCheck(deps('Import ".base" could not be resolved'), ctx(), call("from .base import Base\n"));
    expect(msg).toBeNull();
  });

  it("allows an absolute import of an existing package module", async () => {
    writeFileSync(join(dir, "a.py"), "x = 1\n");
    const pkg = join(dir, "app");
    mkdirSync(join(pkg, "models"), { recursive: true });
    writeFileSync(join(pkg, "models", "base.py"), "class Base:\n    pass\n");
    const msg = await runPreWriteCheck(
      deps('Import "app.models.base" could not be resolved'),
      ctx(),
      call("from app.models.base import Base\n"),
    );
    expect(msg).toBeNull();
  });

  it("still blocks an unresolved import whose module is missing", async () => {
    writeFileSync(join(dir, "a.py"), "x = 1\n");
    const msg = await runPreWriteCheck(
      deps('Import "app.models.missing" could not be resolved'),
      ctx(),
      call("from app.models.missing import X\n"),
    );
    expect(msg).toContain("Draft not written");
  });
});
