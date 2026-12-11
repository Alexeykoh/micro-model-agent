import { describe, expect, it } from "vitest";
import { mcpToolOutcome } from "../../src/modules/mcp/tool-result";

/**
 * INV-15: MCP отдаёт ошибку инструмента в теле успешного JSON-RPC ответа.
 * Раньше такой ответ уходил модели как `success: true`.
 */
describe("mcpToolOutcome", () => {
  it("marks isError results as failed with the tool's text", () => {
    const out = mcpToolOutcome({
      isError: true,
      content: [{ type: "text", text: "file not found" }],
    });
    expect(out.success).toBe(false);
    expect(out.output).toContain("file not found");
  });

  it("marks a JSON-RPC error payload as failed", () => {
    const out = mcpToolOutcome({ error: { message: "permission denied" } });
    expect(out.success).toBe(false);
    expect(out.output).toContain("permission denied");
  });

  it("keeps successful results and string output intact", () => {
    expect(mcpToolOutcome("ok")).toEqual({ success: true, output: "ok" });
    const out = mcpToolOutcome({ content: [{ type: "text", text: "ok" }] });
    expect(out.success).toBe(true);
    expect(out.output).toContain("\"content\"");
  });
});
