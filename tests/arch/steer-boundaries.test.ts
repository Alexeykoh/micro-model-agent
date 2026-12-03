// tests/arch/steer-boundaries.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf-8");

describe("steering boundaries", () => {
  it("keeps the port in core/api and re-exports it", () => {
    expect(read("../../src/core/api/steer.ts")).toContain("export interface SteerPort");
    expect(read("../../src/core/api/index.ts")).toContain("export type { SendMode, SteerItem, SteerPort, SteerEvent }");
  });
});
