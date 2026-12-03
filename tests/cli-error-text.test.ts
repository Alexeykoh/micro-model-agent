import { describe, it, expect } from "vitest";
import { cliErrorText } from "../src/cli/error-text";

describe("cliErrorText", () => {
  const err = new Error("Failed to start server. Is port 12345 in use?");

  it("prints the message, not a bare stack — Bun hides the message in a TS stack header", () => {
    expect(cliErrorText(err)).toBe("Failed to start server. Is port 12345 in use?");
    expect(cliErrorText(err)).not.toContain("    at ");
  });

  it("keeps the stack for --verbose diagnostics", () => {
    expect(cliErrorText(err, true)).toContain("Failed to start server. Is port 12345 in use?");
    expect(cliErrorText(err, true)).toContain("    at ");
  });

  it("handles non-Error throws", () => {
    expect(cliErrorText("boom")).toBe("boom");
  });
});
