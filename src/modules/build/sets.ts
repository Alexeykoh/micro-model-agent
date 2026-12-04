/**
 * Boot-загрузчик edition (W-BC2): находит `.mma/build.yaml`, проверяет манифест
 * и резолвит наборы через `core/build/sets`.
 *
 * Без файла возвращается `null` — тогда реестры работают как раньше (паритет).
 * Невалидный манифест — fail closed (INV-BC-9), а не «тихий дефолт».
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectMmaDir } from "../../config/paths";
import {
  verifyEditionArtifact,
  type EditionArtifact,
} from "../../core/build/edition-artifact";
import { resolveEditionSets, type EditionSets } from "../../core/build/sets";
import { defaultBuildCatalog } from "./catalog";
import { checkBuildManifest } from "./validate";
import type { BuildIssue } from "./types";

/** Кандидаты манифеста: project-слой приоритетнее конфиг-каталога. */
export function buildManifestCandidates(projectDir: string, configDir: string): string[] {
  return [join(projectMmaDir(projectDir), "build.yaml"), join(configDir, "build.yaml")];
}

/** Первый существующий манифест или `null`. */
export function findBuildManifest(projectDir: string, configDir: string): string | null {
  return buildManifestCandidates(projectDir, configDir).find((path) => existsSync(path)) ?? null;
}

function formatIssues(issues: readonly BuildIssue[]): string {
  return issues.map((issue) => `${issue.path} [${issue.code}] ${issue.message}`).join("; ");
}

/**
 * Кандидаты встроенного `edition.json`. В бандле `main.js` `import.meta.url`
 * указывает на `app/main.js`, поэтому артефакт кладётся рядом с ним.
 */
export function bundledEditionCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    join(here, "edition.json"),
    join(here, "..", "edition.json"),
    join(here, "..", "..", "edition.json"),
  ];
}

/** Первый существующий `edition.json` или `null` (source-режим его не имеет). */
export function findBundledEditionJson(): string | null {
  return bundledEditionCandidates().find((path) => existsSync(path)) ?? null;
}

/** Читает и проверяет артефакт: подмена digest — fail closed. */
export function readEditionArtifact(path: string): EditionArtifact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read edition.json at ${path}: ${message}`);
  }
  return verifyEditionArtifact(parsed);
}

/** Встроенный edition из поставки; битый артефакт — исключение, не дефолт. */
export function loadBundledEditionAtBoot(): EditionSets | null {
  const path = findBundledEditionJson();
  return path ? readEditionArtifact(path).sets : null;
}

/**
 * Резолвит наборы edition на старте. `null` — манифеста нет, фильтрации нет.
 * После project/config манифеста проверяется встроенный `edition.json` поставки.
 * @throws если манифест или артефакт невалиден (включая неизвестные ссылки).
 */
export function loadEditionSetsAtBoot(input: {
  configDir: string;
  projectDir: string;
  /** Тестовый шов: явный путь к staged `edition.json`. */
  bundledJson?: string;
}): EditionSets | null {
  const path = findBuildManifest(input.projectDir, input.configDir);
  if (!path) {
    return input.bundledJson
      ? readEditionArtifact(input.bundledJson).sets
      : loadBundledEditionAtBoot();
  }
  const text = readFileSync(path, "utf-8");
  const catalog = defaultBuildCatalog();
  const { manifest, report } = checkBuildManifest({ text, path, catalog });
  if (!manifest || !report.ok) {
    throw new Error(`build manifest rejected: ${formatIssues(report.issues)}`);
  }
  return resolveEditionSets(manifest, catalog);
}
