/**
 * DLP-маска в аргументах записи — не данные. В ses_mxnd03w6 модель записала
 * `.env` как `AUTH_TOKEN=[REDACTED]`, и контейнер падал с INVALID_AUTH_TOKEN.
 */
import { describe, it, expect } from "vitest";
import { enforceNoDlpMaskInArgs } from "../../src/tools/executor-dlp-mask";
import { containsDlpMask } from "../../src/modules/security/dlp-mask";
import type { ToolCall, ToolDefinition } from "../../src/tools/types";

const tool = (name: string) => ({ name } as ToolDefinition);
const call = (args: Record<string, unknown>) => ({ name: "", arguments: args }) as ToolCall;

describe("DLP mask guard", () => {
  it("blocks writing a mask into a file", () => {
    const blocked = enforceNoDlpMaskInArgs(
      tool("write_file"),
      call({ path: "clients/web/.env", content: "AUTH_TOKEN=[REDACTED]\n" }),
    );
    expect(blocked?.success).toBe(false);
    expect(String(blocked?.output)).toMatch(/маска DLP|DLP mask/i);
  });

  it("blocks edit and append with a mask too", () => {
    expect(enforceNoDlpMaskInArgs(tool("edit_file"), call({ new_string: "[SECRET]" }))).not.toBeNull();
    expect(enforceNoDlpMaskInArgs(tool("append_file"), call({ content: "x ‹SECRET:ab12›" }))).not.toBeNull();
  });

  it("does not block reads or real values", () => {
    expect(enforceNoDlpMaskInArgs(tool("read_file"), call({ path: ".env" }))).toBeNull();
    expect(
      enforceNoDlpMaskInArgs(tool("write_file"), call({ content: "AUTH_TOKEN=ebb80793\n" })),
    ).toBeNull();
  });

  it("does not reject edit_file when only the old anchor carries a mask but the new text is real", () => {
    expect(
      enforceNoDlpMaskInArgs(
        tool("edit_file"),
        call({ path: "a.ts", old: "password: '[SECRET]'", new: "password: 'secret123'" }),
      ),
    ).toBeNull();
    expect(
      enforceNoDlpMaskInArgs(tool("edit_file"), call({ path: "a.ts", old: "x", new: "y" })),
    ).toBeNull();
    expect(
      enforceNoDlpMaskInArgs(
        tool("patch_file"),
        call({ path: "a.ts", edits: [{ old: "[SECRET]", new: "real" }] }),
      ),
    ).toBeNull();
    expect(
      enforceNoDlpMaskInArgs(
        tool("patch_file"),
        call({ path: "a.ts", edits: [{ old: "real", new: "[SECRET]" }] }),
      ),
    ).not.toBeNull();
  });

  it("recognises the mask formats used by DLP and logs", () => {
    expect(containsDlpMask("[REDACTED]")).toBe(true);
    expect(containsDlpMask("[SECRET]")).toBe(true);
    expect(containsDlpMask("‹SECRET:1a2b›")).toBe(true);
    expect(containsDlpMask("AUTH_TOKEN=ebb80793")).toBe(false);
  });
});
