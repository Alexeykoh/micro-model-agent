// Uncovered web surface: the edition adapter for settings panels. The server
// resolver owns the allowed panel ids (`selectPanels`); the UI adapter
// `filterPanelSections` must drop everything outside that list while keeping
// the sections of allowed panels untouched. `null` is the no-edition parity
// path.
import { afterEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";
import {
  getActiveEditionSets,
  getActiveEditionSurfaces,
  selectPanels,
  setActiveEditionSets,
  type EditionPanel,
  type EditionSets,
} from "../src/core/build/sets";

setupHappyDom();

const { PANEL_SECTIONS, filterPanelSections } = await import(
  "../src/modules/webui/assets/js/settings/controls.js"
);

afterEach(() => setActiveEditionSets(null));

describe("edition settings panel filtering", () => {
  it("keeps every panel when there is no edition allowlist", () => {
    expect(filterPanelSections(null)).toBe(PANEL_SECTIONS);
    expect(Object.keys(filterPanelSections(null))).toEqual(Object.keys(PANEL_SECTIONS));
    expect(Object.keys(PANEL_SECTIONS)).toContain("general");
    expect(Object.keys(PANEL_SECTIONS)).toContain("security");
  });

  it("drops disallowed panels and keeps allowed panels with their sections", () => {
    const filtered = filterPanelSections(["general", "ui"]);
    expect(Object.keys(filtered).sort()).toEqual(["general", "ui"]);
    expect(filtered.general).toEqual(PANEL_SECTIONS.general);
    expect(filtered.ui).toEqual(PANEL_SECTIONS.ui);
    expect(filtered).not.toHaveProperty("security");
    expect(filtered).not.toHaveProperty("model");
    expect(filtered).not.toHaveProperty("advanced");
  });

  it("an empty allowlist leaves no panels (fail closed)", () => {
    expect(Object.keys(filterPanelSections([]))).toEqual([]);
  });

  it("an unknown panel id does not create an empty panel", () => {
    const filtered = filterPanelSections(["general", "ghost"]);
    expect(Object.keys(filtered)).toEqual(["general"]);
  });
});

describe("active edition surfaces and panels", () => {
  it("exposes the active surfaces and resets to no filter", () => {
    const sets: EditionSets = {
      edition: "core-only",
      modules: [],
      tools: [],
      plugins: [],
      commands: [],
      panels: ["general", "ui"],
      surfaces: ["repl", "web"],
    };
    setActiveEditionSets(sets);
    expect(getActiveEditionSets()).toBe(sets);
    expect(getActiveEditionSurfaces()).toEqual(["repl", "web"]);

    // The resolver's panel ids are what the UI adapter consumes.
    const filtered = filterPanelSections(getActiveEditionSets()?.panels ?? null);
    expect(Object.keys(filtered).sort()).toEqual(["general", "ui"]);

    setActiveEditionSets(null);
    expect(getActiveEditionSurfaces()).toBeNull();
    expect(filterPanelSections(getActiveEditionSurfaces())).toBe(PANEL_SECTIONS);
  });

  it("resolver panel ids feed the same filter (surface intersection)", () => {
    const panels: EditionPanel[] = [
      { id: "general" },
      { id: "service", surfaces: ["daemon"] },
      { id: "ui", surfaces: ["web"] },
    ];
    const webManifest = {
      edition: "web-only",
      version: "0.26.0",
      base: "core-v1",
      modules: { include: [], exclude: [] },
      tools: { tags: [], deny: [] },
      plugins: { bundles: [], allowlist: [] },
      patches: [],
      surfaces: ["web"],
      policy: { provider: "local-file", ref: null },
    };
    const allowed = selectPanels(webManifest, panels);
    expect(allowed).toEqual(["general", "ui"]);
    expect(allowed).not.toContain("service");
    expect(Object.keys(filterPanelSections(allowed)).sort()).toEqual(["general", "ui"]);
  });
});
