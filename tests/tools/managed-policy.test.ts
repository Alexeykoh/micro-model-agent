import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolExecutor } from "../../src/tools/executor";
import { ToolRegistry } from "../../src/tools/registry";
import type { ToolContext, ToolDefinition } from "../../src/tools/types";
import { resetActiveManagedPolicy } from "../../src/modules/build/policy-runtime";
import type { ManagedPolicyState } from "../../src/modules/build/policy";

/**
 * BC3: managed-политика применяется в `ToolExecutor.execute()` — одна точка
 * (INV-9/10). Read-only блокирует мутирующие тулы; enforce добавляет allow/deny
 * поверх локального allowlist и не отменяется им.
 */
afterEach(() => resetActiveManagedPolicy());

const handler = vi.fn(async () => ({ success: true, output: "ok" }));

function logger() {
  return {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    logToolCall: vi.fn(),
    logToolOutput: vi.fn(),
  };
}

function registry(): ToolRegistry {
  const reg = new ToolRegistry();
  const register = (def: Partial<ToolDefinition> & { name: string; caps: ToolDefinition["security"]["caps"] }) => {
    reg.upsert(
      {
        description: "d",
        parameters: { type: "object", properties: {} },
        security: { caps: def.caps },
        handler,
        ...def,
      } as ToolDefinition,
      "core",
    );
  };
  register({ name: "read_file", caps: [{ fs: "read" }] });
  register({ name: "write_file", caps: [{ fs: "write" }] });
  register({ name: "bash", caps: [{ proc: true }] });
  return reg;
}

function executor(policy: ManagedPolicyState, extra: Partial<ToolContext> = {}): {
  exec: ToolExecutor;
  diagnostics: unknown[];
} {
  const diagnostics: unknown[] = [];
  const ctx = {
    config: {} as never,
    baseDir: process.cwd(),
    logger: logger(),
    managedPolicy: policy,
    onDiagnostic: (diag: unknown) => diagnostics.push(diag),
    ...extra,
  } as ToolContext;
  return { exec: new ToolExecutor(registry(), ctx, { getAllPlugins: () => [] }), diagnostics };
}

function readOnly(): ManagedPolicyState {
  return {
    mode: "read-only",
    provider: "signed-remote",
    reason: "expired",
    workspace: null,
    expiresAt: null,
    toolsAllow: null,
    toolsDeny: [],
    modelsAllow: null,
  };
}

function enforce(): ManagedPolicyState {
  return {
    mode: "enforce",
    provider: "signed-remote",
    workspace: "corp",
    expiresAt: "2099-01-01T00:00:00.000Z",
    toolsAllow: ["read_file"],
    toolsDeny: ["bash"],
    modelsAllow: ["good/model"],
  };
}

describe("ToolExecutor managed policy (BC3)", () => {
  it("read-only blocks mutating tools and writes a diagnostic", async () => {
    handler.mockClear();
    const { exec, diagnostics } = executor(readOnly());
    const blocked = await exec.execute({ id: "1", name: "write_file", arguments: {} });
    expect(blocked.success).toBe(false);
    expect(blocked.output).toContain("write_file");
    expect(handler).not.toHaveBeenCalled();
    expect(diagnostics).toHaveLength(1);

    const allowed = await exec.execute({ id: "2", name: "read_file", arguments: {} });
    expect(allowed.success).toBe(true);
  });

  it("deny and allowlist apply to execution and are not widened by local allowlist", async () => {
    handler.mockClear();
    const { exec } = executor(enforce(), { toolAllowlist: ["bash", "read_file"] });
    const denied = await exec.execute({ id: "1", name: "bash", arguments: {} });
    expect(denied.success).toBe(false);
    expect(handler).not.toHaveBeenCalled();

    const notAllowed = await exec.execute({ id: "2", name: "write_file", arguments: {} });
    expect(notAllowed.success).toBe(false);
    expect(handler).not.toHaveBeenCalled();

    const allowed = await exec.execute({ id: "3", name: "read_file", arguments: {} });
    expect(allowed.success).toBe(true);
  });

  it("no managed policy keeps the default path unchanged", async () => {
    const ctx = {
      config: {} as never,
      baseDir: process.cwd(),
      logger: logger(),
    } as ToolContext;
    const exec = new ToolExecutor(registry(), ctx, { getAllPlugins: () => [] });
    const result = await exec.execute({ id: "1", name: "write_file", arguments: {} });
    expect(result.success).toBe(true);
  });

  it("read-only does not crash on a tool without a security declaration", async () => {
    // Malformed plugin tool: `definitionProblem` уже отбраковывает такие, но
    // точка исполнения не должна падать, если определение всё же доехало.
    handler.mockClear();
    const reg = new ToolRegistry();
    reg.upsert(
      {
        name: "plugin__demo__bare",
        description: "d",
        parameters: { type: "object", properties: {} },
        handler,
      } as ToolDefinition,
      "plugin:demo",
    );
    const ctx = {
      config: {} as never,
      baseDir: process.cwd(),
      logger: logger(),
      managedPolicy: readOnly(),
    } as ToolContext;
    const exec = new ToolExecutor(reg, ctx, { getAllPlugins: () => [] });
    const result = await exec.execute({ id: "1", name: "plugin__demo__bare", arguments: {} });
    expect(result.success).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
