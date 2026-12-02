/**
 * Boot-загрузчик edition (W-BC2): находит `.mma/build.yaml`, проверяет манифест
 * и резолвит наборы через `core/build/sets`.
 *
 * Без файла возвращается `null` — тогда реестры работают как раньше (паритет).
 * Невалидный манифест — fail closed (INV-BC-9), а не «тихий дефолт».
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectMmaDir } from "../../config/paths";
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
 * Резолвит наборы edition на старте. `null` — манифеста нет, фильтрации нет.
 * @throws если манифест невалиден (включая неизвестные ссылки и critical).
 */
export function loadEditionSetsAtBoot(input: {
  configDir: string;
  projectDir: string;
}): EditionSets | null {
  const path = findBuildManifest(input.projectDir, input.configDir);
  if (!path) return null;
  const text = readFileSync(path, "utf-8");
  const catalog = defaultBuildCatalog();
  const { manifest, report } = checkBuildManifest({ text, path, catalog });
  if (!manifest || !report.ok) {
    throw new Error(`build manifest rejected: ${formatIssues(report.issues)}`);
  }
  return resolveEditionSets(manifest, catalog);
}
