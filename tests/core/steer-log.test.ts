import { describe, it, expect } from "vitest";
import { userEntry } from "../../src/core/session-log-messages";
import { userMessage } from "../../src/core/session-log-io";

describe("steer log entries", () => {
  it("marks a steered user entry and stays backward compatible", () => {
    expect(userEntry("minsk", undefined, { steerId: "st1" })).toMatchObject({
      type: "user", steered: true, steerId: "st1",
    });
    expect(userEntry("minsk")).not.toHaveProperty("steered");
    expect(userMessage("minsk", { steerId: "st1" })).toMatchObject({ steered: true });
    expect(userMessage("minsk")).not.toHaveProperty("steered");
  });
});
