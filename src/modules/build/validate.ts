/**
 * Семантическая валидация манифеста сборки без применения (W-BC0):
 * ссылки на реальные модули/тулы/плагины/поверхности, critical-модули,
 * совместимость версии, упорядоченные слои, конфликты ключей и managed-приоритет.
 * Чистая функция: ни файлов, ни конфига не пишет.
 */
import type {
  BuildCatalog,
  BuildIssue,
  BuildManifest,
  BuildPatchLayer,
  BuildValidationReport,
} from "./types";
import { parseBuildYaml, readBuildManifest } from "./schema";
import { computeRevision, isVersionCompatible } from "./revision";
import { checkSecretsAndPii } from "./secrets";

function checkReferences(
  manifest: BuildManifest,
  catalog: BuildCatalog,
  issues: BuildIssue[],
): void {
  const modules = new Set(catalog.modules.map((entry) => entry.name));
  const critical = catalog.modules.filter((entry) => entry.critical).map((entry) => entry.name);
  const included = new Set(manifest.modules.include);
  const excluded = new Set(manifest.modules.exclude);
  for (const name of manifest.modules.include) {
    if (!modules.has(name)) {
      issues.push({
        code: "unknown-module",
        path: "modules.include",
        message: `unknown module "${name}"`,
      });
    }
  }
  for (const name of manifest.modules.exclude) {
    if (!modules.has(name)) {
      issues.push({
        code: "unknown-module",
        path: "modules.exclude",
        message: `unknown module "${name}"`,
      });
    } else if (critical.includes(name)) {
      issues.push({
        code: "critical-module-excluded",
        path: "modules.exclude",
        message: `critical module "${name}" cannot be excluded`,
      });
    }
  }
  for (const name of critical) {
    if (!included.has(name) || excluded.has(name)) {
      issues.push({
        code: "critical-module-excluded",
        path: "modules.include",
        message: `critical module "${name}" must be included`,
      });
    }
  }

  const toolNames = new Set(catalog.tools.map((entry) => entry.name));
  for (const name of manifest.tools.deny) {
    if (!toolNames.has(name)) {
      issues.push({
        code: "unknown-tool",
        path: "tools.deny",
        message: `unknown tool "${name}"`,
      });
    }
  }

  const plugins = new Set(catalog.plugins);
  for (const name of manifest.plugins.allowlist) {
    if (!plugins.has(name)) {
      issues.push({
        code: "unknown-plugin",
        path: "plugins.allowlist",
        message: `unknown plugin "${name}"`,
      });
    }
  }

  const surfaces = new Set(catalog.surfaces);
  for (const name of manifest.surfaces) {
    if (!surfaces.has(name)) {
      issues.push({
        code: "unknown-surface",
        path: "surfaces",
        message: `unknown surface "${name}"`,
      });
    }
  }

  if (!catalog.bases.includes(manifest.base)) {
    issues.push({
      code: "unknown-base",
      path: "base",
      message: `unknown base "${manifest.base}"`,
    });
  }
}

function checkLayers(manifest: BuildManifest, issues: BuildIssue[]): void {
  const byKey = new Map<string, BuildPatchLayer[]>();
  for (const layer of manifest.patches) {
    for (const key of Object.keys(layer.values)) {
      const owners = byKey.get(key) ?? [];
      owners.push(layer);
      byKey.set(key, owners);
    }
  }
  for (const [key, owners] of byKey) {
    if (owners.length < 2) continue;
    const managed = owners.filter((layer) => layer.origin === "managed");
    const local = owners.filter((layer) => layer.origin !== "managed");
    if (managed.length > 0 && local.length > 0) {
      issues.push({
        code: "managed-conflict",
        path: `patches.${key}`,
        message: `local layer cannot weaken managed key "${key}"`,
      });
      continue;
    }
    const orders = new Set(owners.map((layer) => layer.order));
    if (orders.size < owners.length) {
      issues.push({
        code: "key-conflict",
        path: `patches.${key}`,
        message: `key "${key}" has owners with equal order`,
      });
    }
  }
}

/** Результат проверки с нормализованным манифестом (для describe/BC1). */
export interface CheckedBuild {
  manifest: BuildManifest | null;
  report: BuildValidationReport;
}

/**
 * Проверяет манифест целиком. Все ошибки собираются до выхода: CLI может
 * напечатать полный список, но ни одна из них не «пропускается».
 */
export function checkBuildManifest(input: {
  text: string;
  path: string;
  catalog: BuildCatalog;
}): CheckedBuild {
  const parsed = parseBuildYaml(input.text);
  const issues: BuildIssue[] = [...parsed.issues];
  const manifest = readBuildManifest(parsed.value, issues);
  if (!manifest) {
    return {
      manifest: null,
      report: {
        ok: false,
        path: input.path,
        edition: null,
        revision: null,
        issues,
      },
    };
  }
  if (!isVersionCompatible(manifest.version, input.catalog.mmaVersion)) {
    issues.push({
      code: "version-incompatible",
      path: "version",
      message: `manifest version ${manifest.version} is incompatible with core ${input.catalog.mmaVersion}`,
    });
  }
  checkReferences(manifest, input.catalog, issues);
  checkLayers(manifest, issues);
  checkSecretsAndPii(input.text, manifest, issues);
  const revision = computeRevision(manifest);
  if (manifest.integrity && manifest.integrity.digest !== revision) {
    issues.push({
      code: "integrity-mismatch",
      path: "integrity.digest",
      message: "declared digest does not match the manifest content",
    });
  }
  return {
    manifest,
    report: {
      ok: issues.length === 0,
      path: input.path,
      edition: manifest.edition,
      revision,
      issues,
    },
  };
}

/** Публичная обёртка: только отчёт (describe-у нужен и манифест). */
export function validateBuildManifest(input: {
  text: string;
  path: string;
  catalog: BuildCatalog;
}): BuildValidationReport {
  return checkBuildManifest(input).report;
}
