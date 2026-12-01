/**
 * Схема манифеста `.mma/build.yaml` (W-BC0 §5): YAML → типизированная модель.
 * Семантические ссылки (модули/тулы/версия/конфликты) проверяет `validate.ts`;
 * здесь только форма, обязательные поля, `source`/`order` и уникальность `id`.
 */
import { parseDocument } from "yaml";
import type { BuildIssue, BuildManifest } from "./types";
import {
  ID_PATTERN,
  MODULE_FIELDS,
  PLUGIN_FIELDS,
  ROOT_FIELDS,
  TOOL_FIELDS,
  VERSION_PATTERN,
  isRecord,
  nonEmptyString,
  objectField,
  stringArray,
  unknownFields,
} from "./schema-fields";
import { parseIntegrity, parsePatches, parsePolicy } from "./schema-layers";

interface ParseResult {
  value: unknown;
  issues: BuildIssue[];
}

/** YAML-парсинг без throw: ошибка синтаксиса — issue, а не падение CLI. */
export function parseBuildYaml(text: string): ParseResult {
  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    return {
      value: null,
      issues: [
        {
          code: "yaml-invalid",
          path: "$",
          message: doc.errors.map((error) => error.message).join("; "),
        },
      ],
    };
  }
  return { value: doc.toJS({ maxAliasCount: 100 }), issues: [] };
}

function checkIdentifier(
  value: string | null,
  field: string,
  issues: BuildIssue[],
): void {
  if (value !== null && !ID_PATTERN.test(value)) {
    issues.push({
      code: "invalid-field",
      path: field,
      message: `${field} must match [a-z0-9-]+`,
    });
  }
}

/**
 * Разбирает уже распарсенный YAML в нормализованный манифест. Возвращает
 * `null`, только если нет обязательного корня; остальные проблемы — в `issues`.
 */
export function readBuildManifest(value: unknown, issues: BuildIssue[]): BuildManifest | null {
  if (!isRecord(value)) {
    issues.push({ code: "root-not-object", path: "$", message: "manifest must be a mapping" });
    return null;
  }
  unknownFields(value, ROOT_FIELDS, "$", issues);

  const edition = nonEmptyString(value, "edition", "$", issues);
  checkIdentifier(edition, "edition", issues);
  const version = nonEmptyString(value, "version", "$", issues);
  if (version !== null && !VERSION_PATTERN.test(version)) {
    issues.push({
      code: "version-invalid",
      path: "version",
      message: "version must be major.minor.patch",
    });
  }
  const base = nonEmptyString(value, "base", "$", issues);
  checkIdentifier(base, "base", issues);

  const modulesRecord = objectField(value, "modules", "$", issues);
  let modules = { include: [] as string[], exclude: [] as string[] };
  if (modulesRecord) {
    unknownFields(modulesRecord, MODULE_FIELDS, "modules", issues);
    modules = {
      include: stringArray(modulesRecord, "include", "modules", issues),
      exclude: stringArray(modulesRecord, "exclude", "modules", issues),
    };
  }
  const toolsRecord = objectField(value, "tools", "$", issues);
  let tools = { tags: [] as string[], deny: [] as string[] };
  if (toolsRecord) {
    unknownFields(toolsRecord, TOOL_FIELDS, "tools", issues);
    tools = {
      tags: stringArray(toolsRecord, "tags", "tools", issues),
      deny: stringArray(toolsRecord, "deny", "tools", issues),
    };
  }
  const pluginsRecord = objectField(value, "plugins", "$", issues);
  let plugins = { bundles: [] as string[], allowlist: [] as string[] };
  if (pluginsRecord) {
    unknownFields(pluginsRecord, PLUGIN_FIELDS, "plugins", issues);
    plugins = {
      bundles: stringArray(pluginsRecord, "bundles", "plugins", issues),
      allowlist: stringArray(pluginsRecord, "allowlist", "plugins", issues),
    };
  }
  const patches = parsePatches(value.patches, issues);
  const surfaces = stringArray(value, "surfaces", "$", issues);
  const policyRecord = objectField(value, "policy", "$", issues);
  const policy = policyRecord === null ? null : parsePolicy(policyRecord, issues);
  const integrity = parseIntegrity(value.integrity, issues);

  if (
    edition === null ||
    version === null ||
    base === null ||
    modulesRecord === null ||
    toolsRecord === null ||
    pluginsRecord === null ||
    policy === null
  ) {
    return null;
  }
  const manifest: BuildManifest = {
    edition,
    version,
    base,
    modules,
    tools,
    plugins,
    patches,
    surfaces,
    policy,
  };
  if (integrity) manifest.integrity = integrity;
  return manifest;
}
