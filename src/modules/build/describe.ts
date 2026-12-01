/**
 * Read-only описание активного edition (W-BC0 `mma build describe`).
 * Дамп содержит только метки, пути/ключи и fingerprint'ы: значения патчей и
 * секреты не публикуются (INV-BC-6).
 */
import type { BuildCatalog, BuildDescribeView, BuildIssue } from "./types";
import { layerFingerprint, orderedLayers } from "./revision";
import { checkBuildManifest } from "./validate";

/** Пустой вид, когда манифеста нет: локальный edition не урезан (INV-BC-11). */
export function emptyBuildDescribe(path: string): BuildDescribeView {
  return {
    schemaVersion: 1,
    active: false,
    manifestPath: path,
    edition: null,
    revision: null,
    base: null,
    modules: { include: [], exclude: [] },
    tools: { tags: [], deny: [] },
    plugins: { bundles: [], allowlist: [] },
    surfaces: [],
    policy: null,
    layers: [],
    issues: [],
  };
}

/** Проверяет манифест и строит безопасный для печати вид. */
export function describeBuildManifest(input: {
  text: string;
  path: string;
  catalog: BuildCatalog;
}): BuildDescribeView {
  const { manifest, report } = checkBuildManifest(input);
  if (!manifest) {
    return {
      ...emptyBuildDescribe(input.path),
      issues: report.issues,
    };
  }
  const issues: BuildIssue[] = report.issues;
  const layers = orderedLayers(manifest).map((layer) => ({
    id: layer.id,
    source: layer.source,
    origin: layer.origin,
    order: layer.order,
    label: layer.label ?? layer.id,
    fingerprint: layerFingerprint(layer),
    keys: Object.keys(layer.values).sort(),
  }));
  return {
    schemaVersion: 1,
    active: report.ok,
    manifestPath: input.path,
    edition: manifest.edition,
    revision: report.revision,
    base: manifest.base,
    modules: manifest.modules,
    tools: manifest.tools,
    plugins: manifest.plugins,
    surfaces: manifest.surfaces,
    policy: manifest.policy,
    layers,
    issues,
  };
}
