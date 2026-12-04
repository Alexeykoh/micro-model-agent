/**
 * Единый резолвер наборов edition (W-BC2): из валидного манифеста и реального
 * каталога получает `{ modules, tools, plugins, commands, panels }`.
 *
 * Это чистый слой без файлов и bootstrap: он не читает `.mma/build.yaml` и не
 * регистрирует ничего. Загрузчик манифеста — `modules/build/sets.ts`.
 *
 * Дефолт (манифеста нет) возвращает ровно каталожные имена и порядок, поэтому
 * путь без edition не отличается от прежнего (INV-BC-1/2). Неизвестная ссылка
 * и исключение critical-модуля — ошибка, а не «работу по умолчанию» (INV-BC-9).
 */
import type { BuildCatalog, BuildManifest } from "../../modules/build/types";

/** Минимальная форма команды: имя и объявленные поверхности. */
export interface EditionCommand {
  readonly name: string;
  readonly surfaces?: readonly string[];
}

/** Минимальная форма панели: id и (опционально) поверхности. */
export interface EditionPanel {
  readonly id: string;
  readonly surfaces?: readonly string[];
}

/** Дополнительные каталоги, которых нет в BuildCatalog (команды/панели). */
export interface EditionCatalogExtras {
  readonly commands?: readonly EditionCommand[];
  readonly panels?: readonly EditionPanel[];
}

/** Разрешённый набор конкретного запуска. */
export interface EditionSets {
  edition: string | null;
  modules: string[];
  tools: string[];
  plugins: string[];
  commands: string[];
  panels: string[];
  surfaces: string[];
}

/** Ошибка резолва: fail closed с причиной (INV-BC-9). */
export class EditionSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditionSelectionError";
  }
}

/** Поверхность edition → поверхности каталога команд (`tui` — часть repl). */
const EDITION_COMMAND_SURFACES: Record<string, readonly string[]> = {
  repl: ["terminal", "tui"],
  web: ["web"],
  daemon: ["daemon"],
  "one-shot": [],
};

function editionCommandSurfaces(surfaces: readonly string[]): Set<string> {
  const allowed = new Set<string>();
  for (const surface of surfaces) {
    for (const mapped of EDITION_COMMAND_SURFACES[surface] ?? []) allowed.add(mapped);
  }
  return allowed;
}

/** Доступна ли команда на выбранных поверхностях edition. */
export function commandAllowedOnSurfaces(
  command: EditionCommand,
  surfaces: readonly string[],
): boolean {
  const allowed = editionCommandSurfaces(surfaces);
  const declared = command.surfaces ?? ["terminal", "tui"];
  return declared.some((surface) => allowed.has(surface));
}

function intersects(values: readonly string[], allowed: readonly string[]): boolean {
  return values.some((value) => allowed.includes(value));
}

function unknown(names: readonly string[], known: ReadonlySet<string>, path: string): void {
  for (const name of names) {
    if (!known.has(name)) {
      throw new EditionSelectionError(`unknown ${path} "${name}"`);
    }
  }
}

/** Набор модулей: include/exclude + critical из каталога (INV-BC-1). */
export function selectModules(manifest: BuildManifest | null, catalog: BuildCatalog): string[] {
  const all = catalog.modules.map((entry) => entry.name);
  const known = new Set(all);
  if (!manifest) return all;
  unknown(manifest.modules.include, known, "module");
  unknown(manifest.modules.exclude, known, "module");

  const critical = catalog.modules.filter((entry) => entry.critical).map((entry) => entry.name);
  for (const name of manifest.modules.exclude) {
    if (critical.includes(name)) {
      throw new EditionSelectionError(`critical module "${name}" cannot be excluded`);
    }
  }
  if (manifest.modules.include.length > 0) {
    for (const name of critical) {
      if (!manifest.modules.include.includes(name)) {
        throw new EditionSelectionError(`critical module "${name}" must be included`);
      }
    }
  }

  const include = new Set(manifest.modules.include);
  const exclude = new Set(manifest.modules.exclude);
  const useInclude = include.size > 0;
  return all.filter(
    (name) => (!useInclude || include.has(name) || critical.includes(name)) && !exclude.has(name),
  );
}

/** Набор тулов: tags (пусто — все) минус deny; порядок — каталожный. */
export function selectTools(manifest: BuildManifest | null, catalog: BuildCatalog): string[] {
  const all = catalog.tools.map((entry) => entry.name);
  if (!manifest) return all;
  unknown(manifest.tools.deny, new Set(all), "tool");
  const tags = manifest.tools.tags;
  const deny = new Set(manifest.tools.deny);
  return catalog.tools
    .filter((entry) => (tags.length === 0 || intersects(entry.tags, tags)) && !deny.has(entry.name))
    .map((entry) => entry.name);
}

/** Набор builtin-плагинов: allowlist (пусто — все). Bundles — внешние. */
export function selectPlugins(manifest: BuildManifest | null, catalog: BuildCatalog): string[] {
  const all = catalog.plugins;
  if (!manifest) return [...all];
  unknown(manifest.plugins.allowlist, new Set(all), "plugin");
  if (manifest.plugins.allowlist.length === 0) return [...all];
  const allowed = new Set(manifest.plugins.allowlist);
  return all.filter((name) => allowed.has(name));
}

/** Набор команд: фильтр по поверхностям edition; без манифеста — все. */
export function selectCommands(
  manifest: BuildManifest | null,
  commands: readonly EditionCommand[],
): string[] {
  if (!manifest) return commands.map((command) => command.name);
  return commands
    .filter((command) => commandAllowedOnSurfaces(command, manifest.surfaces))
    .map((command) => command.name);
}

/** Набор панелей: панель без `surfaces` видна всегда; иначе — пересечение. */
export function selectPanels(
  manifest: BuildManifest | null,
  panels: readonly EditionPanel[],
): string[] {
  if (!manifest) return panels.map((panel) => panel.id);
  return panels
    .filter((panel) => !panel.surfaces || intersects(panel.surfaces, manifest.surfaces))
    .map((panel) => panel.id);
}

/** Общий резолв всех наборов. `extras` нужны только тестам/адаптерам. */
export function resolveEditionSets(
  manifest: BuildManifest | null,
  catalog: BuildCatalog,
  extras: EditionCatalogExtras = {},
): EditionSets {
  return {
    edition: manifest?.edition ?? null,
    modules: selectModules(manifest, catalog),
    tools: selectTools(manifest, catalog),
    plugins: selectPlugins(manifest, catalog),
    commands: selectCommands(manifest, extras.commands ?? []),
    panels: selectPanels(manifest, extras.panels ?? []),
    surfaces: manifest ? [...manifest.surfaces] : [...catalog.surfaces],
  };
}

/** Фильтр произвольных записей по разрешённым именам; `null/undefined` — все. */
export function selectByName<T extends { name: string }>(
  entries: readonly T[],
  allowed: readonly string[] | null | undefined,
): T[] {
  if (!allowed) return [...entries];
  const set = new Set(allowed);
  return entries.filter((entry) => set.has(entry.name));
}

// ── Активный снимок для поверхностей без bootstrap-контекста (команды) ──────

let activeSets: EditionSets | null = null;

/** Фиксирует набор запуска: команды фильтруются по его поверхностям. */
export function setActiveEditionSets(sets: EditionSets | null): void {
  activeSets = sets;
}

/** Активный набор или `null` (дефолтный путь без манифеста). */
export function getActiveEditionSets(): EditionSets | null {
  return activeSets;
}

/** Поверхности активного edition; `null` — фильтра нет (паритет). */
export function getActiveEditionSurfaces(): readonly string[] | null {
  return activeSets?.surfaces ?? null;
}
