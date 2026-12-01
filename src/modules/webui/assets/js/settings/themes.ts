// Browser-local UI themes. The `id` is the body class consumed by
// `console.css`, `groovebox.css`, `metallica.css`, `omarchy.css`,
// `themes.css` and `archetype-themes.css`; `colors` are the three swatch dots
// shown on the settings card. Keep this list in sync with the pre-paint
// whitelist in `index.html` (guarded by tests/webui-themes.test.ts).
export interface UiTheme {
  id: string;
  /** Picker section: base/color themes vs archetypes vs seasonal vs album/fandom vs OS themes. */
  group: "color" | "archetype" | "seasonal" | "themed" | "os";
  /** [ground, accent, secondary] — preview only. */
  colors: readonly [string, string, string];
}

export const UI_THEMES: readonly UiTheme[] = [
  { id: "console", group: "color", colors: ["#0a0a0b", "#d0cecc", "#86d992"] },
  { id: "groovebox", group: "color", colors: ["#120e16", "#ff7ac6", "#6fe3ff"] },
  { id: "flat", group: "color", colors: ["#141414", "#e6edf3", "#c4a8ec"] },
  { id: "neon", group: "color", colors: ["#07060f", "#ff3ec8", "#3ee8ff"] },
  { id: "paper", group: "color", colors: ["#f7f0e2", "#a33a2c", "#2b241b"] },
  { id: "contrast", group: "color", colors: ["#000000", "#ffffff", "#ffd400"] },
  { id: "phosphor-green", group: "archetype", colors: ["#020402", "#53ff53", "#9fca9f"] },
  { id: "phosphor-amber", group: "archetype", colors: ["#060402", "#ffb020", "#e6b96a"] },
  { id: "ibm-3270", group: "archetype", colors: ["#000814", "#00d8ff", "#57ff7a"] },
  { id: "dos-norton", group: "archetype", colors: ["#001a66", "#ffe45c", "#7df0ff"] },
  { id: "matrix", group: "archetype", colors: ["#000200", "#00ff41", "#7ecf7e"] },
  { id: "red-alert", group: "archetype", colors: ["#0b0b0c", "#ff4d4d", "#d2d0ce"] },
  { id: "medical", group: "archetype", colors: ["#061012", "#4fd1c5", "#58d68d"] },
  { id: "blueprint", group: "archetype", colors: ["#07182b", "#7cc7ff", "#dcecff"] },
  { id: "thermal", group: "archetype", colors: ["#0a0908", "#ff8a3d", "#7bdff2"] },
  { id: "night-ops", group: "archetype", colors: ["#050704", "#7fa35a", "#a8b89a"] },
  { id: "paper-tape", group: "archetype", colors: ["#f7f3ea", "#a83024", "#201c16"] },
  { id: "hacker-noir", group: "archetype", colors: ["#050505", "#baff2a", "#d8d8d8"] },
  { id: "industrial", group: "archetype", colors: ["#101110", "#f2c14e", "#ddd8ce"] },
  { id: "oceanic", group: "archetype", colors: ["#041018", "#53d8c6", "#cde8ea"] },
  { id: "ember", group: "archetype", colors: ["#0c0705", "#ff7a2f", "#ead8c8"] },
  { id: "icebox", group: "archetype", colors: ["#f5fafc", "#007090", "#142430"] },
  { id: "synthwave", group: "archetype", colors: ["#0b0814", "#ff4fd8", "#56d8ff"] },
  { id: "forest-ops", group: "archetype", colors: ["#0a100a", "#98b06a", "#cfdac7"] },
  { id: "mono-ink", group: "archetype", colors: ["#0a0a0a", "#f0f0f0", "#8c8c8c"] },
  { id: "signal-orange", group: "archetype", colors: ["#0c0c0b", "#ff8a1c", "#d6d2cc"] },
  { id: "aura", group: "archetype", colors: ["#15141b", "#a277ff", "#61ffca"] },
  { id: "winter", group: "seasonal", colors: ["#071019", "#9fdcff", "#c7d7e2"] },
  { id: "spring", group: "seasonal", colors: ["#0f1711", "#ff9ec4", "#9be59b"] },
  { id: "summer", group: "seasonal", colors: ["#04141a", "#ffd34d", "#4fe3d7"] },
  { id: "autumn", group: "seasonal", colors: ["#170d08", "#ff9a3d", "#e4644f"] },
  { id: "metallica", group: "themed", colors: ["#22131d", "#f2f2f2", "#d4a555"] },
  { id: "omarchy", group: "os", colors: ["#1a1b26", "#7aa2f7", "#bb9af7"] },
];

export const UI_THEME_IDS: readonly string[] = UI_THEMES.map((t) => t.id).filter(
  (id): id is string => id !== "flat",
);
