import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultBuildCatalog,
  describeBuildManifest,
  emptyBuildDescribe,
  validateBuildManifest,
  type BuildCatalog,
  type BuildIssueCode,
  type BuildValidationReport,
} from "../../src/modules/build";

/**
 * Гейт W-BC0 (build composition §9): схема/обязательные поля/source/order/id,
 * fail closed на неизвестные ссылки, critical, версию и владельцев ключей,
 * managed-приоритет и отсутствие секретов/PII в дампе. Применение здесь не
 * тестируется: BC0 — read-only контракт.
 */
const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURES = join(REPO_ROOT, "tests", "fixtures", "build");

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

/**
 * Каталог-стенд: `session` объявлен critical, чтобы проверить fail closed на
 * отсутствующий critical-модуль (в текущем реальном реестре таких нет).
 */
const CATALOG: BuildCatalog = {
  modules: [
    { name: "session", critical: true },
    { name: "execution", critical: false },
    { name: "indexer", critical: false },
    { name: "lsp", critical: false },
    { name: "mcp", critical: false },
    { name: "memory", critical: false },
    { name: "skills", critical: false },
    { name: "documents", critical: false },
    { name: "browser", critical: false },
  ],
  tools: [
    { name: "bash", tags: ["shell"] },
    { name: "read_file", tags: ["file"] },
  ],
  plugins: ["notify"],
  surfaces: ["repl", "web", "daemon", "one-shot"],
  bases: ["core-v1"],
  mmaVersion: "0.26.3",
};

function checkText(text: string): BuildValidationReport {
  return validateBuildManifest({ text, path: "inline.yaml", catalog: CATALOG });
}

function codes(report: BuildValidationReport): BuildIssueCode[] {
  return report.issues.map((issue) => issue.code);
}

function expectCode(report: BuildValidationReport, code: BuildIssueCode): void {
  expect(codes(report)).toContain(code);
}

describe("build composition W-BC0: schema and manifest contract", () => {
  it("accepts a complete manifest and derives a revision", () => {
    const report = checkText(fixture("valid.yaml"));
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.edition).toBe("enterprise-pilot");
    expect(report.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("rejects bad edition/source/order/duplicate id", () => {
    const report = checkText(fixture("invalid-schema.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "invalid-field");
    expectCode(report, "unknown-source");
    expectCode(report, "duplicate-layer-id");
    const paths = report.issues.map((issue) => issue.path);
    expect(paths).toContain("edition");
    expect(paths).toContain("patches[2].source");
    expect(paths).toContain("patches[2].order");
  });

  it("requires every top-level field and rejects unknown fields", () => {
    const missing = checkText("edition: only\nextra: true\n");
    expect(missing.ok).toBe(false);
    expectCode(missing, "unknown-field");
    expect(missing.issues.filter((issue) => issue.code === "missing-field").length).toBeGreaterThan(3);
  });

  it("orders layers deterministically by (order, id)", () => {
    const text = fixture("key-conflict.yaml").replaceAll("order: 10", "order: 30");
    const view = describeBuildManifest({ text, path: "inline.yaml", catalog: CATALOG });
    expect(view.layers.map((layer) => layer.id)).toEqual(["first", "second"]);
    expect(view.layers[0].order).toBe(30);
  });
});

describe("build composition W-BC0: fail closed on references and ownership", () => {
  it("rejects an unknown module, tool, plugin and surface", () => {
    const report = checkText(fixture("unknown-refs.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "unknown-module");
    expectCode(report, "unknown-tool");
    expectCode(report, "unknown-plugin");
    expectCode(report, "unknown-surface");
  });

  it("rejects a manifest that omits a critical module", () => {
    const report = checkText(fixture("missing-critical.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "critical-module-excluded");
  });

  it("rejects an incompatible core version", () => {
    const report = checkText(fixture("version-incompatible.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "version-incompatible");
    expect(report.issues.find((issue) => issue.code === "version-incompatible")?.path).toBe(
      "version",
    );
  });

  it("rejects two owners of one key at equal order", () => {
    const report = checkText(fixture("key-conflict.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "key-conflict");
  });

  it("rejects a local layer that weakens a managed key", () => {
    const report = checkText(fixture("managed-weakening.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "managed-conflict");
  });

  it("rejects contradicting source/origin and bad integrity digest", () => {
    // Фикстуры на Windows чекаутятся с CRLF: без нормализации `.replace("policy:\n")`
    // молча не срабатывает, и проверка integrity пропускается.
    const report = checkText(
      fixture("valid.yaml")
        .replace(/\r\n/g, "\n")
        .replace("source: managed://policy/corp-baseline", "source: managed://policy/corp-baseline\n    origin: project")
        .replace("policy:\n", "integrity:\n  digest: sha256:1111111111111111111111111111111111111111111111111111111111111111\npolicy:\n"),
    );
    expect(report.ok).toBe(false);
    expectCode(report, "origin-conflict");
    expectCode(report, "integrity-mismatch");
  });
});

describe("build composition W-BC0: secrets/PII never reach describe", () => {
  it("rejects literal secrets and PII in the manifest", () => {
    const report = checkText(fixture("secrets.yaml"));
    expect(report.ok).toBe(false);
    expectCode(report, "secret-in-manifest");
    expectCode(report, "pii-in-manifest");
  });

  it("describe prints labels/fingerprints, never values or secret refs", () => {
    const view = describeBuildManifest({
      text: fixture("valid.yaml"),
      path: ".mma/build.yaml",
      catalog: CATALOG,
    });
    const dump = JSON.stringify(view);
    expect(view.active).toBe(true);
    expect(dump).not.toContain("CORP_API_KEY");
    expect(dump).not.toContain("sk-live");
    expect(dump).not.toContain('"values"');
    expect(view.layers.every((layer) => !("values" in layer))).toBe(true);
    expect(view.layers[0].keys).toContain("provider.apiKey");
  });

  it("returns an inactive empty view when there is no manifest", () => {
    const view = emptyBuildDescribe(".mma/build.yaml");
    expect(view.active).toBe(false);
    expect(view.edition).toBeNull();
    expect(view.layers).toEqual([]);
  });

  it("revision is stable for the same manifest and changes with values", () => {
    const first = checkText(fixture("valid.yaml"));
    const second = checkText(fixture("valid.yaml"));
    const changed = checkText(fixture("valid.yaml").replace("browser.enabled: true", "browser.enabled: false"));
    expect(first.revision).toBe(second.revision);
    expect(changed.revision).not.toBe(first.revision);
  });
});

describe("build composition W-BC0: catalog comes from real registries", () => {
  it("includes actual modules, tools and builtin plugins", () => {
    const catalog = defaultBuildCatalog();
    expect(catalog.modules.map((entry) => entry.name)).toContain("session");
    expect(catalog.modules.map((entry) => entry.name)).toContain("execution");
    expect(catalog.tools.map((entry) => entry.name)).toContain("bash");
    expect(catalog.plugins).toContain("notify");
    expect(catalog.bases).toContain("core-v1");
    expect(catalog.surfaces).toContain("repl");
  });
});
