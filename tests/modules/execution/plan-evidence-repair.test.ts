import { describe, it, expect } from "vitest";
import { parseEvidence } from "../../../src/modules/execution/plan-parse";

describe("parseEvidence auto-repair", () => {
  it("returns null when evidence is omitted", () => {
    const r = parseEvidence({}, ["create a.ts"]);
    expect(r.evidence).toBeNull();
    expect(r.error).toBeNull();
    expect(r.warnings).toEqual([]);
  });

  it("pads missing values with behavioral and warns", () => {
    const r = parseEvidence({ evidence: ["static"] }, ["create a.ts", "build app"]);
    expect(r.error).toBeNull();
    expect(r.evidence).toEqual(["static", "behavioral"]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("2");
  });

  it("drops extra values and warns instead of rejecting the plan", () => {
    const r = parseEvidence({ evidence: ["static", "behavioral"] }, ["create a.ts"]);
    expect(r.error).toBeNull();
    expect(r.evidence).toEqual(["static"]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("behavioral");
  });

  it("still rejects invalid values", () => {
    const r = parseEvidence({ evidence: ["weird"] }, ["create a.ts"]);
    expect(r.evidence).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it("rejects a non-array evidence", () => {
    const r = parseEvidence({ evidence: "static" }, ["create a.ts"]);
    expect(r.evidence).toBeNull();
    expect(r.error).toBeTruthy();
  });
});
