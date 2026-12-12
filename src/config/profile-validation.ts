/**
 * Разбор и валидация config profile до первой записи (H02 §5.2/§5.5).
 * Чистые функции: JSON-текст → слои → список ошибок. Значение секрета в
 * сообщения не попадает; ошибка любого слоя отменяет резолв целиком.
 */
import { parseConfigValue } from "./registry-parse";
import { resolveConfigKey, type ConfigKeyDef } from "./registry";
import {
  PROFILE_ORIGINS,
  inferProfileOrigin,
  type ConfigProfileIssue,
  type ConfigProfileLayer,
  type ProfileOrigin,
} from "./profile-types";
import { checkLayerConflicts } from "./profile-conflicts";

const ROOT_FIELDS = new Set(["profile", "version", "layers"]);
const LAYER_FIELDS = new Set(["id", "source", "origin", "order", "values", "label"]);
const ID_PATTERN = /^[a-z0-9-]+$/;
const SECRET_KEY_PATTERN =
  /(^|\.)(apiKey|api_key|apikey|token|tokens|secret|password|authorization|webhookUrl|webhookSecret|clientSecret|client_secret|accessToken|refreshToken|privateKey|refresh_token)$/i;
const SECRET_REFERENCE_PATTERN = /^(\$\{(?:env|keychain):[^}]+\}|(?:env|keychain|secret|ref):\/\/\S+)$/;

interface ParsedProfile {
  profile?: string;
  version: number;
  layers: ConfigProfileLayer[];
  issues: ConfigProfileIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Приводит типизированное значение JSON/YAML к raw-строке `setConfigValue`. */
export function coerceRawValue(
  def: ConfigKeyDef,
  value: unknown,
): { ok: true; raw: string } | { ok: false } {
  switch (def.valueType) {
    case "string":
      return typeof value === "string" ? { ok: true, raw: value } : { ok: false };
    case "bool":
      return typeof value === "boolean" ? { ok: true, raw: String(value) } : { ok: false };
    case "int":
      return typeof value === "number" && Number.isInteger(value)
        ? { ok: true, raw: String(value) }
        : { ok: false };
    case "share":
      return typeof value === "number" && Number.isFinite(value)
        ? { ok: true, raw: String(value) }
        : { ok: false };
    case "enum":
      return typeof value === "string" ? { ok: true, raw: value } : { ok: false };
    case "list":
      return Array.isArray(value) && value.every((item) => typeof item === "string")
        ? { ok: true, raw: JSON.stringify(value) }
        : { ok: false };
    case "json": {
      if (value === undefined) return { ok: false };
      const raw = JSON.stringify(value);
      return typeof raw === "string" ? { ok: true, raw } : { ok: false };
    }
  }
}

function validateValue(
  key: string,
  value: unknown,
  path: string,
  issues: ConfigProfileIssue[],
): void {
  const def = resolveConfigKey(key);
  if (!def) {
    issues.push({ code: "unknown-key", path, message: `unknown config key "${key}"` });
    return;
  }
  if (def.key !== key) {
    issues.push({
      code: "alias-key",
      path,
      message: `alias "${key}" is not allowed; use canonical "${def.key}"`,
    });
    return;
  }
  if (def.readOnly) {
    issues.push({ code: "read-only", path, message: `key "${key}" is read-only` });
    return;
  }
  const raw = coerceRawValue(def, value);
  if (!raw.ok || !parseConfigValue(def, raw.raw).ok) {
    issues.push({
      code: "invalid-value",
      path,
      message: `value for "${key}" must be a valid ${def.valueType}`,
    });
    return;
  }
  if (
    typeof value === "string" &&
    SECRET_KEY_PATTERN.test(key) &&
    !SECRET_REFERENCE_PATTERN.test(value)
  ) {
    issues.push({
      code: "secret-in-profile",
      path,
      message: "secret value must be an env/keychain reference, not a literal",
    });
  }
}

function readLayer(value: unknown, index: number, issues: ConfigProfileIssue[]): ConfigProfileLayer | null {
  const path = `layers[${index}]`;
  if (!isRecord(value)) {
    issues.push({ code: "invalid-field", path, message: "expected an object" });
    return null;
  }
  for (const field of Object.keys(value)) {
    if (!LAYER_FIELDS.has(field)) {
      issues.push({ code: "unknown-field", path: `${path}.${field}`, message: `unknown field "${field}"` });
    }
  }
  const id = value.id;
  if (typeof id !== "string" || id.trim() === "") {
    issues.push({ code: "missing-field", path: `${path}.id`, message: "non-empty string required" });
    return null;
  }
  if (!ID_PATTERN.test(id)) {
    issues.push({ code: "invalid-field", path: `${path}.id`, message: "id must match [a-z0-9-]+" });
  }
  const source = value.source;
  if (typeof source !== "string" || source.trim() === "") {
    issues.push({ code: "missing-field", path: `${path}.source`, message: "non-empty string required" });
    return null;
  }
  const inferred = inferProfileOrigin(source);
  if (!inferred) {
    issues.push({ code: "unknown-source", path: `${path}.source`, message: "source must be scheme://path" });
  }
  let origin: ProfileOrigin | undefined = inferred ?? undefined;
  const rawOrigin = value.origin;
  if (rawOrigin !== undefined) {
    if (typeof rawOrigin !== "string" || !(PROFILE_ORIGINS as readonly string[]).includes(rawOrigin)) {
      issues.push({ code: "invalid-field", path: `${path}.origin`, message: "unknown origin" });
    } else if (inferred && rawOrigin !== inferred) {
      issues.push({
        code: "origin-conflict",
        path: `${path}.origin`,
        message: `origin "${rawOrigin}" contradicts source "${source}"`,
      });
    } else {
      origin = rawOrigin as ProfileOrigin;
    }
  }
  if (typeof value.order !== "number" || !Number.isInteger(value.order)) {
    issues.push({ code: "invalid-field", path: `${path}.order`, message: "order must be an integer" });
  }
  if (!isRecord(value.values)) {
    issues.push({ code: "invalid-field", path: `${path}.values`, message: "expected an object" });
    return null;
  }
  if (origin === undefined) return null;
  const layer: ConfigProfileLayer = {
    id,
    source,
    origin,
    order: typeof value.order === "number" ? value.order : 0,
    values: value.values,
  };
  if (typeof value.label === "string" && value.label.trim() !== "") layer.label = value.label;
  for (const key of Object.keys(value.values)) {
    validateValue(key, value.values[key], `${path}.values.${key}`, issues);
  }
  return layer;
}

/** Разбирает уже распарсенный JSON в профиль и валидирует слои. */
export function readConfigProfile(value: unknown): ParsedProfile {
  const issues: ConfigProfileIssue[] = [];
  if (!isRecord(value)) {
    issues.push({ code: "root-not-object", path: "$", message: "profile must be an object" });
    return { version: 1, layers: [], issues };
  }
  for (const field of Object.keys(value)) {
    if (!ROOT_FIELDS.has(field)) {
      issues.push({ code: "unknown-field", path: field, message: `unknown field "${field}"` });
    }
  }
  const profile = typeof value.profile === "string" && value.profile.trim() !== "" ? value.profile : undefined;
  const version = Number.isInteger(value.version) ? (value.version as number) : 1;
  if (value.version !== undefined && !Number.isInteger(value.version)) {
    issues.push({ code: "invalid-field", path: "version", message: "version must be an integer" });
  }
  if (!Array.isArray(value.layers)) {
    issues.push({ code: "missing-field", path: "layers", message: "layers array required" });
    return { version, layers: [], issues };
  }
  const layers: ConfigProfileLayer[] = [];
  const seen = new Set<string>();
  value.layers.forEach((item, index) => {
    const layer = readLayer(item, index, issues);
    if (!layer) return;
    if (seen.has(layer.id)) {
      issues.push({
        code: "duplicate-id",
        path: `layers[${index}].id`,
        message: `duplicate layer id "${layer.id}"`,
      });
      return;
    }
    seen.add(layer.id);
    layers.push(layer);
  });
  checkLayerConflicts(layers, issues);
  const result: ParsedProfile = { version, layers, issues };
  if (profile !== undefined) result.profile = profile;
  return result;
}

/** Перекрёстная проверка набора слоёв из разных файлов (без JSON-парсинга). */
export function validateProfileLayers(layers: ConfigProfileLayer[]): ConfigProfileIssue[] {
  const issues: ConfigProfileIssue[] = [];
  const seen = new Set<string>();
  layers.forEach((layer, index) => {
    if (!ID_PATTERN.test(layer.id)) {
      issues.push({ code: "invalid-field", path: `layers[${index}].id`, message: "id must match [a-z0-9-]+" });
    }
    if (seen.has(layer.id)) {
      issues.push({ code: "duplicate-id", path: `layers[${index}].id`, message: `duplicate layer id "${layer.id}"` });
    }
    seen.add(layer.id);
    const inferred = inferProfileOrigin(layer.source);
    if (!inferred) {
      issues.push({
        code: "unknown-source",
        path: `layers[${index}].source`,
        message: "source must be scheme://path",
      });
    } else if (layer.origin !== inferred) {
      issues.push({
        code: "origin-conflict",
        path: `layers[${index}].origin`,
        message: `origin "${layer.origin}" contradicts source "${layer.source}"`,
      });
    }
    if (!Number.isInteger(layer.order)) {
      issues.push({ code: "invalid-field", path: `layers[${index}].order`, message: "order must be an integer" });
    }
    for (const key of Object.keys(layer.values)) {
      validateValue(key, layer.values[key], `layers[${index}].values.${key}`, issues);
    }
  });
  checkLayerConflicts(layers, issues);
  return issues;
}
