/**
 * Резолвер config profile (H02 §5.4): валидация всех слоёв → детерминированная
 * сортировка `(originRank, order, id)` → применение к снимку базы через
 * `setConfigValueSilent` → атрибуция, revision и объединение эффектов.
 *
 * Чистый слой: не читает и не пишет файлы, живые эффекты не применяет. Ошибка
 * любого слоя отменяет резолв целиком — частичного дерева не существует.
 */
import { createHash } from "node:crypto";
import { DEFAULTS } from "./defaults";
import { resolveConfigKey } from "./registry";
import { setConfigValueSilent } from "./registry";
import { redactConfigSecrets } from "./redact";
import { canonicalJson } from "../modules/build/revision";
import type { AppConfig } from "./types";
import type { ConfigEffect } from "./effects";
import {
  ORIGIN_RANK,
  type ConfigAttribution,
  type ConfigLayerView,
  type ConfigProfileIssue,
  type ConfigProfileLayer,
  type ResolveProfileResult,
} from "./profile-types";
import { coerceRawValue, validateProfileLayers } from "./profile-validation";

/** Стабильный порядок слоёв: происхождение, затем order, затем id. */
export function sortProfileLayers(layers: readonly ConfigProfileLayer[]): ConfigProfileLayer[] {
  return [...layers].sort(
    (a, b) =>
      ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] ||
      a.order - b.order ||
      a.id.localeCompare(b.id),
  );
}

function digestOf(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

/** Checksum слоя: digest его меток и значений (значения не публикуются). */
export function layerChecksum(layer: ConfigProfileLayer): string {
  return digestOf({
    id: layer.id,
    source: layer.source,
    origin: layer.origin,
    order: layer.order,
    values: layer.values,
  });
}

/**
 * Revision снимка: digest `{ schemaVersion, orderedLayers, values }`. Секреты
 * заменяются до хеширования — digest не выдаёт и не зависит от их значений.
 */
export function computeConfigRevision(
  config: AppConfig,
  layers: readonly ConfigLayerView[] = [],
): string {
  return digestOf({
    schemaVersion: 1,
    orderedLayers: layers.map((layer) => ({
      id: layer.id,
      source: layer.source,
      order: layer.order,
      checksum: layer.checksum,
    })),
    values: redactConfigSecrets(config),
  });
}

function layerView(layer: ConfigProfileLayer): ConfigLayerView {
  return {
    id: layer.id,
    source: layer.source,
    origin: layer.origin,
    order: layer.order,
    label: layer.label ?? layer.id,
    checksum: layerChecksum(layer),
    keys: Object.keys(layer.values).sort(),
  };
}

/**
 * Резолвит профиль поверх переданной базы (по умолчанию — `DEFAULTS`).
 * Возвращает либо готовое дерево, либо список всех ошибок; дерево при ошибке
 * не публикуется.
 */
export function resolveConfigProfile(input: {
  base?: AppConfig;
  layers: readonly ConfigProfileLayer[];
}): ResolveProfileResult {
  const issues = validateProfileLayers([...input.layers]);
  if (issues.length > 0) return { ok: false, issues };

  const config: AppConfig = structuredClone(input.base ?? DEFAULTS);
  const ordered = sortProfileLayers(input.layers);
  const attribution: Record<string, ConfigAttribution> = {};
  const effects: ConfigEffect[] = [];

  for (const layer of ordered) {
    for (const key of Object.keys(layer.values).sort()) {
      const def = resolveConfigKey(key);
      if (!def) {
        const issue: ConfigProfileIssue = {
          code: "unknown-key",
          path: `${layer.id}.${key}`,
          message: `unknown config key "${key}"`,
        };
        return { ok: false, issues: [issue] };
      }
      const raw = coerceRawValue(def, layer.values[key]);
      if (!raw.ok) {
        const issue: ConfigProfileIssue = {
          code: "invalid-value",
          path: `${layer.id}.${key}`,
          message: `value for "${key}" must be a valid ${def.valueType}`,
        };
        return { ok: false, issues: [issue] };
      }
      const written = setConfigValueSilent(config, key, raw.raw);
      if (!written.ok) {
        const issue: ConfigProfileIssue = {
          code: "invalid-value",
          path: `${layer.id}.${key}`,
          message: `value for "${key}" rejected by the registry (${written.reason})`,
        };
        return { ok: false, issues: [issue] };
      }
      attribution[key] = {
        layerId: layer.id,
        source: layer.source,
        origin: layer.origin,
        order: layer.order,
      };
      for (const effect of written.effects) {
        if (!effects.includes(effect)) effects.push(effect);
      }
    }
  }

  const layers = ordered.map(layerView);
  return {
    ok: true,
    resolution: {
      config,
      attribution,
      layers,
      effects,
      revision: computeConfigRevision(config, layers),
    },
  };
}
