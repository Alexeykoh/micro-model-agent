import { describe, expect, it } from "vitest";
import { checkBuildManifest } from "../../src/modules/build";
import type { BuildCatalog } from "../../src/modules/build";

const CATALOG: BuildCatalog = {
  modules: [
    { name: "session", critical: true },
    { name: "execution", critical: true },
    { name: "indexer", critical: false },
  ],
  tools: [{ name: "bash", tags: ["shell"] }],
  plugins: [],
  surfaces: ["repl"],
  bases: ["core-v1"],
  mmaVersion: "0.26.3",
};

interface ManifestInput {
  include: string;
  patches?: string[];
}

function manifestText(input: ManifestInput): string {
  return [
    "edition: probe",
    "version: 0.26.3",
    "base: core-v1",
    "modules:",
    `  include: ${input.include}`,
    "  exclude: []",
    "tools:",
    "  tags: []",
    "  deny: []",
    "plugins:",
    "  bundles: []",
    "  allowlist: []",
    ...((input.patches?.length ?? 0) > 0 ? ["patches:", ...input.patches!] : ["patches: []"]),
    "surfaces: [repl]",
    "policy:",
    "  provider: local-file",
    "  ref: null",
  ].join("\n");
}

function check(input: ManifestInput) {
  return checkBuildManifest({ text: manifestText(input), path: "inline.yaml", catalog: CATALOG });
}

function codes(input: ManifestInput): string[] {
  return check(input).report.issues.map((issue) => issue.code);
}

const layer = (id: string, source: string, order: number, value: boolean): string[] => [
  `  - id: ${id}`,
  `    source: ${source}`,
  `    order: ${order}`,
  "    values:",
  `      browser.enabled: ${value}`,
];

describe("build manifest: modules.include empty", () => {
  it("treats an empty include as 'all modules', so criticals are implicit", () => {
    const result = check({ include: "[]" });
    expect(result.report.ok).toBe(true);
    expect(codes({ include: "[]" })).not.toContain("critical-module-excluded");
  });

  it("still rejects a critical module explicitly excluded", () => {
    const text = manifestText({ include: "[]" }).replace(
      "  exclude: []",
      "  exclude: [session]",
    );
    const report = checkBuildManifest({ text, path: "inline.yaml", catalog: CATALOG }).report;
    expect(report.issues.map((issue) => issue.code)).toContain("critical-module-excluded");
  });

  it("rejects a non-empty include that omits a critical module", () => {
    expect(codes({ include: "[indexer]" })).toContain("critical-module-excluded");
  });
});

describe("build manifest: shared layer-conflict semantics", () => {
  it("same key at equal order with equal values is an ordered override, not a conflict", () => {
    expect(
      codes({ include: "[session, execution]", patches: [...layer("a", "local://a", 10, true), ...layer("b", "local://b", 10, true)] }),
    ).not.toContain("key-conflict");
  });

  it("same key at equal order with different values is key-conflict", () => {
    expect(
      codes({ include: "[session, execution]", patches: [...layer("a", "local://a", 10, true), ...layer("b", "local://b", 10, false)] }),
    ).toContain("key-conflict");
  });

  it("same order from different origin ranks is not a conflict", () => {
    expect(
      codes({ include: "[session, execution]", patches: [...layer("a", "project://a", 10, true), ...layer("b", "local://b", 10, false)] }),
    ).not.toContain("key-conflict");
  });

  it("different order on one key is deterministic precedence", () => {
    expect(
      codes({ include: "[session, execution]", patches: [...layer("a", "local://a", 10, true), ...layer("b", "local://b", 20, false)] }),
    ).not.toContain("key-conflict");
  });

  it("a local owner cannot weaken a managed key", () => {
    expect(
      codes({ include: "[session, execution]", patches: [...layer("m", "managed://a", 10, true), ...layer("l", "local://b", 20, false)] }),
    ).toContain("managed-conflict");
  });
});
