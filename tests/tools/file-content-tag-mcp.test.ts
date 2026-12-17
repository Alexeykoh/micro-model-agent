import { describe, expect, it } from "vitest";
import { tagBlockedFileContent } from "../../src/tools/file-content-tag";
import { isTaggedFileContent } from "../../src/modules/security/data-policy/file-content";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";
import type { ToolContext } from "../../src/tools/types";
import type { RegisteredTool } from "../../src/tools/registry";

const policy: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, providerBlockGlobs: ["secret/**"] };
const ctx = {
  config: { security: { dataPolicy: policy } },
  baseDir: "C:\\work\\proj",
} as unknown as ToolContext;
const output = { success: true, output: "TOPSECRET-MCP" };

function mcpTool(pathArgs?: string[]): RegisteredTool {
  return {
    name: "mcp__srv__read",
    tags: ["mcp"],
    security: { caps: [], ...(pathArgs ? { pathArgs } : {}) },
  } as unknown as RegisteredTool;
}

describe("MCP file-content tagging", () => {
  it("masks nested MCP args without pathArgs (mcp_call.args.path)", () => {
    const call = {
      id: "c1",
      name: "mcp__srv__read",
      arguments: { server: "srv", tool: "read", args: { path: "secret/.env" } },
    };
    const res = tagBlockedFileContent(mcpTool(), call as never, output, ctx);
    expect(isTaggedFileContent(res.output)).toBe(true);
  });

  it("tags when nested args contain a blocked path even with declared pathArgs elsewhere", () => {
    const call = {
      id: "c1",
      name: "mcp__srv__read",
      arguments: { path: "public/a.txt", extra: { file: "secret/a.txt" } },
    };
    const res = tagBlockedFileContent(mcpTool(["path"]), call as never, output, ctx);
    expect(isTaggedFileContent(res.output)).toBe(true);
  });

  it("does not tag public MCP args", () => {
    const call = {
      id: "c1",
      name: "mcp__srv__read",
      arguments: { args: { path: "public/a.txt" } },
    };
    const res = tagBlockedFileContent(mcpTool(), call as never, output, ctx);
    expect(isTaggedFileContent(res.output)).toBe(false);
  });
});
