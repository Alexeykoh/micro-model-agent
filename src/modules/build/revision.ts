/**
 * Детерминированный revision/fingerprint сборки: канонический JSON и sha256.
 * Значения не публикуются — наружу отдаётся только digest (INV-BC-5/6).
 */
import { createHash } from "crypto";
import type { BuildManifest, BuildPatchLayer } from "./types";

/** Стабильная JSON-сериализация: сортировка ключей во всех объектах. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function digestOf(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

/** Слои в детерминированном порядке `(order, id)` (INV-BC-3). */
export function orderedLayers(manifest: BuildManifest): BuildPatchLayer[] {
  return [...manifest.patches].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** Revision снимка: digest канонического манифеста без самого `integrity`. */
export function computeRevision(manifest: BuildManifest): string {
  return digestOf({
    schemaVersion: 1,
    edition: manifest.edition,
    version: manifest.version,
    base: manifest.base,
    modules: manifest.modules,
    tools: manifest.tools,
    plugins: manifest.plugins,
    patches: orderedLayers(manifest).map((layer) => ({
      id: layer.id,
      source: layer.source,
      origin: layer.origin,
      order: layer.order,
      values: layer.values,
    })),
    surfaces: manifest.surfaces,
    policy: manifest.policy,
  });
}

/** Fingerprint слоя для дампа: тоже digest, без публикации `values`. */
export function layerFingerprint(layer: BuildPatchLayer): string {
  return digestOf({
    id: layer.id,
    source: layer.source,
    origin: layer.origin,
    order: layer.order,
    values: layer.values,
  });
}

function parseVersion(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Совместимость версии ядра. Бета `0.x` — минор ломающий, поэтому нужен тот же
 * major.minor; после 1.0 достаточно того же major и minor ≤ текущего.
 */
export function isVersionCompatible(manifestVersion: string, mmaVersion: string): boolean {
  const wanted = parseVersion(manifestVersion);
  const current = parseVersion(mmaVersion);
  if (!wanted || !current) return false;
  if (wanted[0] !== current[0]) return false;
  return wanted[0] === 0 ? wanted[1] === current[1] : wanted[1] <= current[1];
}
