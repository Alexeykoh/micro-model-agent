import { describe, expect, it } from "vitest";
import { displayHost, displayUrl } from "../../src/modules/webui/display-url";

describe("webui display url", () => {
  it("keeps an explicit host and port", () => {
    expect(displayUrl("127.0.0.1", 4319)).toBe("http://127.0.0.1:4319");
    expect(displayUrl("localhost", 1)).toBe("http://localhost:1");
  });

  it("replaces wildcard binds with a usable host", () => {
    expect(displayHost("0.0.0.0")).not.toBe("0.0.0.0");
    expect(displayHost("0.0.0.0").length).toBeGreaterThan(0);
    expect(displayHost("[::]")).not.toBe("[::]");
  });
});
