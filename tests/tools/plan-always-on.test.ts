import { describe, expect, it } from "vitest";
import { createPlanToolDefinitions } from "../../src/modules/execution/plan-tool";

describe("plan tools visibility", () => {
  it("plan and plan_step are alwaysOn so the mandatory plan is callable from iteration 1", () => {
    const defs = createPlanToolDefinitions({} as never);
    const plan = defs.find((d) => d.name === "plan");
    const step = defs.find((d) => d.name === "plan_step");
    expect(plan?.alwaysOn).toBe(true);
    expect(step?.alwaysOn).toBe(true);
    expect(plan?.tags).toContain("core");
    expect(step?.tags).toContain("core");
  });
});
