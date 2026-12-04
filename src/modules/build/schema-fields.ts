/**
 * Примитивы схемы манифеста: наборы допустимых полей, проверки типов и разбор
 * `source`. Вынесено из `schema.ts`, чтобы файл контракта оставался небольшим.
 */
import {
  BUILD_ORIGINS,
  BUILD_SOURCE_SCHEMES,
  type BuildIssue,
  type BuildOrigin,
  type BuildSourceScheme,
} from "./types";

export const ROOT_FIELDS = new Set([
  "edition",
  "version",
  "base",
  "modules",
  "tools",
  "plugins",
  "patches",
  "surfaces",
  "policy",
  "integrity",
]);
export const MODULE_FIELDS = new Set(["include", "exclude"]);
export const TOOL_FIELDS = new Set(["tags", "deny"]);
export const PLUGIN_FIELDS = new Set(["bundles", "allowlist"]);
export const PATCH_FIELDS = new Set(["id", "source", "origin", "order", "values", "label"]);
export const POLICY_FIELDS = new Set(["provider", "ref"]);
export const INTEGRITY_FIELDS = new Set(["digest"]);

export const ID_PATTERN = /^[a-z0-9-]+$/;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

const ORIGIN_BY_SCHEME: Record<BuildSourceScheme, BuildOrigin> = {
  managed: "managed",
  local: "local-distribution",
  project: "project",
  home: "home",
  cli: "cli",
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function required(record: Record<string, unknown>, field: string): unknown {
  const value = record[field];
  if (value === undefined || value === null) return undefined;
  return value;
}

export function unknownFields(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  issues: BuildIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      issues.push({
        code: "unknown-field",
        path: `${path}.${key}`,
        message: `unknown field "${key}"`,
      });
    }
  }
}

export function stringArray(
  record: Record<string, unknown>,
  field: string,
  path: string,
  issues: BuildIssue[],
): string[] {
  const value = required(record, field);
  if (value === undefined) {
    issues.push({ code: "missing-field", path: `${path}.${field}`, message: "required field" });
    return [];
  }
  if (!Array.isArray(value)) {
    issues.push({
      code: "invalid-field",
      path: `${path}.${field}`,
      message: "expected an array of strings",
    });
    return [];
  }
  const out: string[] = [];
  value.forEach((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      issues.push({
        code: "invalid-field",
        path: `${path}.${field}[${index}]`,
        message: "expected a non-empty string",
      });
      return;
    }
    out.push(item);
  });
  return out;
}

export function objectField(
  record: Record<string, unknown>,
  field: string,
  path: string,
  issues: BuildIssue[],
): Record<string, unknown> | null {
  const value = required(record, field);
  if (value === undefined) {
    issues.push({ code: "missing-field", path: `${path}.${field}`, message: "required field" });
    return null;
  }
  if (!isRecord(value)) {
    issues.push({ code: "invalid-field", path: `${path}.${field}`, message: "expected an object" });
    return null;
  }
  return value;
}

export function nonEmptyString(
  record: Record<string, unknown>,
  field: string,
  path: string,
  issues: BuildIssue[],
): string | null {
  const value = required(record, field);
  if (value === undefined) {
    issues.push({ code: "missing-field", path: `${path}.${field}`, message: "required field" });
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    issues.push({
      code: "invalid-field",
      path: `${path}.${field}`,
      message: "expected a non-empty string",
    });
    return null;
  }
  return value;
}

/** Разбирает `scheme://path`; возвращает origin и путь либо issue. */
export function inferSource(
  source: string,
  path: string,
  issues: BuildIssue[],
): { origin: BuildOrigin; sourcePath: string } | null {
  const match = /^([a-z]+):\/\/(.+)$/.exec(source);
  if (!match) {
    issues.push({
      code: "unknown-source",
      path,
      message: "source must be scheme://path",
    });
    return null;
  }
  const scheme = match[1];
  const sourcePath = match[2];
  if (!(BUILD_SOURCE_SCHEMES as readonly string[]).includes(scheme) || sourcePath.trim() === "") {
    issues.push({
      code: "unknown-source",
      path,
      message: `unsupported source scheme "${scheme}"`,
    });
    return null;
  }
  return { origin: ORIGIN_BY_SCHEME[scheme as BuildSourceScheme], sourcePath };
}

/** Допустимый origin (для валидации явного поля). */
export function isOrigin(value: string): value is BuildOrigin {
  return (BUILD_ORIGINS as readonly string[]).includes(value);
}
