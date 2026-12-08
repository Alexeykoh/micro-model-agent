// INV-R13: эмпирическая проба — только диагностика. Решение о reasoning
// принимается по декларации, а не по вердикту пробы.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(path, "utf8");

describe("reasoning probe is not a gate", () => {
  it("resolver and negotiation do not read probePassed", () => {
    expect(read("src/core/agent/reasoning-resolver.ts")).not.toContain("probePassed");
    expect(read("src/core/agent/reasoning-negotiation.ts")).not.toContain("probePassed");
  });

  it("startup and provider switch do not run the support probe", () => {
    expect(read("src/core/bootstrap/provider-reasoning-probe.ts")).not.toContain(
      "probeReasoningSupport",
    );
    expect(read("src/core/agent/provider-probes.ts")).not.toContain("probeReasoningSupportCached");
  });

  it("empirical verification lives only in the diagnostics command", () => {
    expect(read("src/cli/reasoning-commands.ts")).toContain("verifyReasoningSupport");
  });
});
