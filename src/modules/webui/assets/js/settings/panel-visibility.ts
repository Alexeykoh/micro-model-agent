// Edition-политика панелей настроек. Серверный резолвер (src/core/build/sets)
// владеет списком разрешённых панелей, веб лишь применяет его: сама таблица
// PANEL_SECTIONS остаётся единственным источником правды по секциям.
// null — путь без манифеста (всё видно, байт-в-байт как раньше).
import { settings } from "../store.js";
import type { Dict } from "../core/store/types.js";
import { filterPanelSections, keyToPanel } from "./controls.js";

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

/**
 * Принимает аддитивное поле `editionPanels` из `GET /api/config`.
 * Отсутствие поля — нет edition; мусор вместо массива — fail closed (пусто).
 */
export function setEditionPanels(value: unknown): void {
  if (value === undefined || value === null) {
    settings.editionPanels = null;
    return;
  }
  settings.editionPanels = isStringList(value) ? [...value] : [];
}

/** Панели после применения allowlist; [] при пустом/неизвестном списке. */
export function visiblePanelSections(): Record<string, Dict[]> {
  return filterPanelSections(settings.editionPanels);
}

export function sectionsFor(panel: string): Dict[] {
  return visiblePanelSections()[panel] ?? [];
}

export function isPanelVisible(panel: string): boolean {
  return panel in visiblePanelSections();
}

export function visiblePanelIds(): string[] {
  return Object.keys(visiblePanelSections());
}

/** Поиск индексирует только ключи видимых панелей. */
export function visibleKeyToPanel(): Map<string, string> {
  return keyToPanel(visiblePanelSections());
}

/** Прячем пункты меню и контейнеры панелей, которых нет в allowlist edition. */
export function applyPanelVisibility(): void {
  const allowed = new Set(visiblePanelIds());
  document.querySelectorAll<HTMLElement>("#setMenu .mi[data-p]").forEach((mi) => {
    mi.hidden = !allowed.has(mi.dataset.p ?? "");
  });
  document.querySelectorAll<HTMLElement>(".content-col .panel").forEach((pane) => {
    pane.hidden = !allowed.has(pane.id.replace(/^p-/, ""));
  });
}
