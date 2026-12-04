import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultBuildCatalog,
  validateBuildManifest,
  type BuildManifest,
} from "../../src/modules/build";
import {
  EditionSelectionError,
  resolveEditionSets,
  selectModules,
  type EditionCommand,
  type EditionPanel,
} from "../../src/core/build/sets";

/**
 * Гейт W-BC2 (build composition §9.7): наборы модулей/тулов/плагинов/команд/
 * панелей выводятся из одного резолвера, два edition дают разные наборы, а
 * дефолт (без манифеста) совпадает с текущими реестрами. Плюс fail closed на
 * неизвестные ссылки и critical-модуль (INV-BC-1/9).
 */
const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const CATALOG = defaultBuildCatalog();

const COMMANDS: EditionCommand[] = [
  { name: "help", surfaces: ["terminal", "tui", "web", "daemon"] },
  { name: "status", surfaces: ["terminal", "tui", "web", "daemon"] },
  { name: "diagnostics", surfaces: ["daemon"] },
];

const PANELS: EditionPanel[] = [
  { id: "general" },
  { id: "model" },
  { id: "service", surfaces: ["daemon"] },
];

function manifest(overrides: Partial<BuildManifest>): BuildManifest {
  return {
    edition: "test-edition",
    version: CATALOG.mmaVersion,
    base: "core-v1",
    modules: { include: [], exclude: [] },
    tools: { tags: [], deny: [] },
    plugins: { bundles: [], allowlist: [] },
    patches: [],
    surfaces: [...CATALOG.surfaces],
    policy: { provider: "local-file", ref: null },
    ...overrides,
  };
}

const CORE_ONLY = manifest({
  edition: "core-only",
  modules: { include: ["execution", "session", "indexer", "lsp"], exclude: [] },
  tools: { tags: ["file", "core"], deny: [] },
  plugins: { bundles: [], allowlist: ["notify"] },
  surfaces: ["repl"],
});

const FULL = manifest({
  edition: "full",
  modules: { include: CATALOG.modules.map((entry) => entry.name), exclude: [] },
  tools: { tags: [], deny: [] },
  plugins: { bundles: [], allowlist: [] },
  surfaces: [...CATALOG.surfaces],
});

describe("edition sets W-BC2: default path has parity", () => {
  it("no manifest returns exactly the catalog order", () => {
    const sets = resolveEditionSets(null, CATALOG, { commands: COMMANDS, panels: PANELS });
    expect(sets.edition).toBeNull();
    expect(sets.modules).toEqual(CATALOG.modules.map((entry) => entry.name));
    expect(sets.tools).toEqual(CATALOG.tools.map((entry) => entry.name));
    expect(sets.plugins).toEqual([...CATALOG.plugins]);
    expect(sets.commands).toEqual(COMMANDS.map((command) => command.name));
    expect(sets.panels).toEqual(PANELS.map((panel) => panel.id));
    expect(sets.surfaces).toEqual([...CATALOG.surfaces]);
  });
});

describe("edition sets W-BC2: two editions load different sets", () => {
  it("core-only and full differ in modules, tools, plugins, commands and panels", () => {
    const core = resolveEditionSets(CORE_ONLY, CATALOG, { commands: COMMANDS, panels: PANELS });
    const full = resolveEditionSets(FULL, CATALOG, { commands: COMMANDS, panels: PANELS });

    expect(core.modules).toEqual(["execution", "session", "indexer", "lsp"]);
    expect(full.modules).toHaveLength(CATALOG.modules.length);
    expect(core.modules).not.toEqual(full.modules);

    expect(core.tools.length).toBeGreaterThan(0);
    expect(core.tools.length).toBeLessThan(full.tools.length);
    expect(core.tools).not.toEqual(full.tools);

    expect(core.plugins).toEqual(["notify"]);
    expect(full.plugins.length).toBeGreaterThan(1);

    expect(core.commands).toEqual(["help", "status"]);
    expect(full.commands).toEqual(["help", "status", "diagnostics"]);

    expect(core.panels).toEqual(["general", "model"]);
    expect(full.panels).toEqual(["general", "model", "service"]);
  });

  it("an empty include means all modules; exclude removes only named ones", () => {
    const sets = selectModules(manifest({ modules: { include: [], exclude: ["memory"] } }), CATALOG);
    expect(sets).not.toContain("memory");
    expect(sets).toContain("execution");
    expect(sets).toContain("documents");
  });
});

describe("edition sets W-BC2: fail closed (INV-BC-1/9)", () => {
  it("the resolver rejects unknown modules, tools and plugins", () => {
    expect(() =>
      resolveEditionSets(manifest({ modules: { include: ["ghost"], exclude: [] } }), CATALOG),
    ).toThrow(EditionSelectionError);
    expect(() =>
      resolveEditionSets(manifest({ tools: { tags: [], deny: ["ghost"] } }), CATALOG),
    ).toThrow(EditionSelectionError);
    expect(() =>
      resolveEditionSets(manifest({ plugins: { bundles: [], allowlist: ["ghost"] } }), CATALOG),
    ).toThrow(EditionSelectionError);
  });

  it("a critical module cannot be excluded or omitted from include", () => {
    expect(() =>
      resolveEditionSets(manifest({ modules: { include: [], exclude: ["execution"] } }), CATALOG),
    ).toThrow(/critical module "execution" cannot be excluded/);
    expect(() =>
      resolveEditionSets(manifest({ modules: { include: ["execution"], exclude: [] } }), CATALOG),
    ).toThrow(/critical module "session" must be included/);
  });

  it("manifest validation fails closed on the same references", () => {
    const yaml = [
      "edition: core-only",
      `version: ${CATALOG.mmaVersion}`,
      "base: core-v1",
      "modules:",
      "  include: [session, ghost]",
      "  exclude: [execution]",
      "tools:",
      "  tags: []",
      "  deny: [ghost]",
      "plugins:",
      "  bundles: []",
      "  allowlist: [ghost]",
      "patches: []",
      "surfaces: [repl]",
      "policy:",
      "  provider: local-file",
      "  ref: null",
    ].join("\n");
    const report = validateBuildManifest({ text: yaml, path: "inline.yaml", catalog: CATALOG });
    const codes = report.issues.map((issue) => issue.code);
    expect(report.ok).toBe(false);
    expect(codes).toContain("critical-module-excluded");
    expect(codes).toContain("unknown-module");
    expect(codes).toContain("unknown-tool");
    expect(codes).toContain("unknown-plugin");
  });
});

describe("edition sets W-BC2: registry gate 7", () => {
  const read = (relativePath: string): string =>
    readFileSync(join(REPO_ROOT, relativePath), "utf-8");

  it("registries are built through the single resolver", () => {
    const modulesPhase = read("src/core/bootstrap/modules-phase.ts");
    expect(modulesPhase).toMatch(/selectByName\(candidates, input\.editionSets\?\.modules\)/);
    // Новый императивный список имён вместо резолвера — падение.
    expect(modulesPhase).not.toMatch(/moduleHost\.register\(executionModuleDef\(/);
    expect(modulesPhase).not.toMatch(/\[\s*["']execution["'][^\]]*["']session["']/);

    expect(read("src/tools/index.ts")).toMatch(/selectByName\(tools, opts\?\.tools\)/);
    expect(read("src/core/commands/spec.ts")).toMatch(
      /commandAllowedOnSurfaces|getActiveEditionSurfaces/,
    );
    expect(read("src/modules/webui/assets/js/settings/controls.ts")).toMatch(
      /export function filterPanelSections/,
    );
  });
});
