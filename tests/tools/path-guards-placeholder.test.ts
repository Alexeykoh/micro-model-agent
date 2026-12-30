import { describe, expect, it } from "vitest";
import { unresolvedPlaceholder } from "../../src/tools/path-guards";

describe("unresolvedPlaceholder", () => {
  it("detects full, truncated and masked DLP placeholders", () => {
    expect(unresolvedPlaceholder("C:\\work\\<PATH:70c8a9174fb6>")).toBe("<PATH>");
    expect(unresolvedPlaceholder("<PATH:43fef21b>")).toBe("<PATH>");
    expect(unresolvedPlaceholder("<PATH:43fe>")).toBe("<PATH>");
    expect(unresolvedPlaceholder("<PATH>")).toBe("<PATH>");
    expect(unresolvedPlaceholder("‹PATH:abc›")).toBe("<PATH>");
    expect(unresolvedPlaceholder("[PATH]")).toBe("<PATH>");
    expect(unresolvedPlaceholder("[SECRET]\\file")).toBe("<SECRET>");
  });

  it("does not flag ordinary workdirs", () => {
    expect(unresolvedPlaceholder("C:\\Users\\Alexe\\.mma")).toBeNull();
    expect(unresolvedPlaceholder("src/components")).toBeNull();
    expect(unresolvedPlaceholder("<T>")).toBeNull();
  });
});
