/**
 * Разбор вложенных объектов манифеста: патч-слои, политика, integrity.
 * Семантика слоёв проверяется в `validate.ts`; здесь — форма и владельцы.
 */
import {
  BUILD_POLICY_PROVIDERS,
  type BuildIssue,
  type BuildOrigin,
  type BuildPatchLayer,
  type BuildPolicy,
  type BuildPolicyProvider,
} from "./types";
import {
  DIGEST_PATTERN,
  ID_PATTERN,
  INTEGRITY_FIELDS,
  PATCH_FIELDS,
  POLICY_FIELDS,
  inferSource,
  isOrigin,
  isRecord,
  nonEmptyString,
  objectField,
  required,
  unknownFields,
} from "./schema-fields";

function parseLayer(value: unknown, index: number, issues: BuildIssue[]): BuildPatchLayer | null {
  const path = `patches[${index}]`;
  if (!isRecord(value)) {
    issues.push({ code: "invalid-field", path, message: "expected an object" });
    return null;
  }
  unknownFields(value, PATCH_FIELDS, path, issues);
  const id = nonEmptyString(value, "id", path, issues);
  if (id !== null && !ID_PATTERN.test(id)) {
    issues.push({
      code: "invalid-field",
      path: `${path}.id`,
      message: "id must match [a-z0-9-]+",
    });
  }
  const source = nonEmptyString(value, "source", path, issues);
  const parsedSource = source === null ? null : inferSource(source, `${path}.source`, issues);
  const rawOrder = required(value, "order");
  let order = 0;
  if (rawOrder === undefined) {
    issues.push({ code: "missing-field", path: `${path}.order`, message: "required field" });
  } else if (!Number.isInteger(rawOrder)) {
    issues.push({
      code: "invalid-field",
      path: `${path}.order`,
      message: "order must be an integer",
    });
  } else {
    order = rawOrder as number;
  }
  const values = objectField(value, "values", path, issues);
  let origin: BuildOrigin | undefined = parsedSource?.origin;
  const rawOrigin = value.origin;
  if (rawOrigin !== undefined) {
    if (typeof rawOrigin !== "string" || !isOrigin(rawOrigin)) {
      issues.push({
        code: "invalid-field",
        path: `${path}.origin`,
        message: "unknown origin",
      });
    } else if (parsedSource && rawOrigin !== parsedSource.origin) {
      issues.push({
        code: "origin-conflict",
        path: `${path}.origin`,
        message: `origin "${rawOrigin}" contradicts source "${source}"`,
      });
    } else {
      origin = rawOrigin;
    }
  }
  let label: string | undefined;
  if (value.label !== undefined) {
    if (typeof value.label !== "string" || value.label.trim() === "") {
      issues.push({
        code: "invalid-field",
        path: `${path}.label`,
        message: "label must be a non-empty string",
      });
    } else {
      label = value.label;
    }
  }
  if (id === null || source === null || values === null || origin === undefined) return null;
  const layer: BuildPatchLayer = { id, source, origin, order, values };
  if (label !== undefined) layer.label = label;
  return layer;
}

export function parsePatches(value: unknown, issues: BuildIssue[]): BuildPatchLayer[] {
  if (value === undefined) {
    issues.push({ code: "missing-field", path: "patches", message: "required field" });
    return [];
  }
  if (!Array.isArray(value)) {
    issues.push({ code: "invalid-field", path: "patches", message: "expected an array" });
    return [];
  }
  const layers: BuildPatchLayer[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    const layer = parseLayer(item, index, issues);
    if (!layer) return;
    if (seen.has(layer.id)) {
      issues.push({
        code: "duplicate-layer-id",
        path: `patches[${index}].id`,
        message: `duplicate layer id "${layer.id}"`,
      });
      return;
    }
    seen.add(layer.id);
    layers.push(layer);
  });
  return layers;
}

export function parsePolicy(value: unknown, issues: BuildIssue[]): BuildPolicy | null {
  if (!isRecord(value)) {
    issues.push({ code: "invalid-field", path: "policy", message: "expected an object" });
    return null;
  }
  unknownFields(value, POLICY_FIELDS, "policy", issues);
  const rawProvider = required(value, "provider");
  if (rawProvider === undefined) {
    issues.push({ code: "missing-field", path: "policy.provider", message: "required field" });
    return null;
  }
  if (
    typeof rawProvider !== "string" ||
    !(BUILD_POLICY_PROVIDERS as readonly string[]).includes(rawProvider)
  ) {
    issues.push({
      code: "invalid-field",
      path: "policy.provider",
      message: `provider must be one of ${BUILD_POLICY_PROVIDERS.join(", ")}`,
    });
    return null;
  }
  const provider = rawProvider as BuildPolicyProvider;
  const ref = value.ref;
  if (ref !== undefined && ref !== null && typeof ref !== "string") {
    issues.push({ code: "invalid-field", path: "policy.ref", message: "expected a string or null" });
    return null;
  }
  const refText = typeof ref === "string" ? ref.trim() : null;
  if (provider === "signed-remote" && !refText) {
    issues.push({
      code: "missing-field",
      path: "policy.ref",
      message: "signed-remote policy requires a ref",
    });
    return null;
  }
  if (provider === "local-file" && refText) {
    issues.push({
      code: "invalid-field",
      path: "policy.ref",
      message: "local-file policy must not carry a remote ref",
    });
    return null;
  }
  return { provider, ref: refText };
}

export function parseIntegrity(
  value: unknown,
  issues: BuildIssue[],
): { digest: string } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    issues.push({ code: "invalid-field", path: "integrity", message: "expected an object" });
    return undefined;
  }
  unknownFields(value, INTEGRITY_FIELDS, "integrity", issues);
  const digest = nonEmptyString(value, "digest", "integrity", issues);
  if (digest === null) return undefined;
  if (!DIGEST_PATTERN.test(digest)) {
    issues.push({
      code: "invalid-field",
      path: "integrity.digest",
      message: "expected sha256:<64 hex chars>",
    });
    return undefined;
  }
  return { digest };
}
