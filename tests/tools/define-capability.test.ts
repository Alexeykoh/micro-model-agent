import { describe, it, expect } from "vitest";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { defineCapabilityTool } from "../../src/tools/define-capability";
import { EXCLUDED_TOOLS } from "../../src/modules/changes/capture";
import type { ToolContext } from "../../src/tools/types";

/** define_capability пишет файл: декларация и область записи (аудит W2). */
describe("define_capability: декларация и область (W2)", () => {
  it("declares fs:write and is excluded from change snapshots", () => {
    expect(defineCapabilityTool.security.caps).toContainEqual({ fs: "write" });
    expect(EXCLUDED_TOOLS.define_capability).toBeTruthy();
    expect(EXCLUDED_TOOLS.git).toBeTruthy();
  });

  it("respects the onboarding write allowlist before touching the drafts dir", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "mma-define-cap-"));
    let wrote = false;
    const ctx = {
      baseDir,
      config: { security: { paths: { enabled: true, denied: [], allowed: [] } } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      writePathAllowlist: [join(baseDir, "AGENTS.md")],
      pluginDrafts: {
        write: () => {
          wrote = true;
          return { ok: false, evicted: [], written: false };
        },
      },
    } as unknown as ToolContext;

    const res = await defineCapabilityTool.handler(ctx, {
      name: "demo",
      description: "demo",
      parameters: { type: "object", properties: {} },
      code: "return { output: 'ok' };",
      permissions: ["fs:read"],
    });
    expect(res.success).toBe(false);
    expect(wrote).toBe(false);
    expect(res.output).toContain("not allowed");
  });
});
