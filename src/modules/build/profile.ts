/**
 * Связка config profile с build composition и boot: чтение файлов профиля
 * (home/project) и манифеста с `patches`, применение слоёв до чтения конфига
 * модулями. Живых эффектов на boot нет — резолвнутое дерево и есть вход.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectMmaDir } from "../../config/paths";
import { resolveConfigProfile } from "../../config/profile-resolve";
import { parseConfigProfile } from "../../config/profile-file";
import type {
  ConfigAttribution,
  ConfigProfileIssue,
  ConfigProfileLayer,
} from "../../config/profile-types";
import type { AppConfig } from "../../config/types";
import type { BuildIssue } from "./types";
import { parseBuildYaml, readBuildManifest } from "./schema";
import { registerModuleConfigKeysAtBoot } from "./profile-keys";

export interface LoadedProfileLayers {
  layers: ConfigProfileLayer[];
  /** Реально прочитанные файлы (для диагностики), в порядке применения. */
  sources: string[];
  issues: ConfigProfileIssue[];
  /** Имя edition/profile из файла (для события сборки). */
  edition?: string;
}

/** Кандидаты файлов профиля по приоритету (первый существующий — путь по умолчанию). */
export function profileCandidates(projectDir: string, configDir: string): string[] {
  return [
    join(projectMmaDir(projectDir), "config-profile.json"),
    join(projectMmaDir(projectDir), "build.yaml"),
    join(configDir, "config-profile.json"),
    join(configDir, "build.yaml"),
  ];
}

/** Первый существующий файл профиля или `null`. */
export function findProfileFile(projectDir: string, configDir: string): string | null {
  return profileCandidates(projectDir, configDir).find((path) => existsSync(path)) ?? null;
}

function buildIssueToProfile(issue: BuildIssue): ConfigProfileIssue {
  return {
    code: issue.code === "yaml-invalid" ? "json-invalid" : "invalid-field",
    path: issue.path,
    message: issue.message,
  };
}

/** Слои из JSON-профиля или YAML-манифеста (`patches`); значения не печатаются. */
export function readProfileLayers(path: string): LoadedProfileLayers {
  const text = readFileSync(path, "utf-8");
  if (/\.ya?ml$/i.test(path)) {
    const parsed = parseBuildYaml(text);
    const issues: ConfigProfileIssue[] = parsed.issues.map(buildIssueToProfile);
    const manifestIssues: BuildIssue[] = [];
    const manifest = readBuildManifest(parsed.value, manifestIssues);
    for (const issue of manifestIssues) {
      if (issue.path.startsWith("patches")) issues.push(buildIssueToProfile(issue));
    }
    if (!manifest) {
      if (issues.length === 0) {
        issues.push({ code: "invalid-field", path: "$", message: "manifest has no usable patches" });
      }
      return { layers: [], sources: [path], issues };
    }
    return { layers: manifest.patches, sources: [path], issues, edition: manifest.edition };
  }
  const profile = parseConfigProfile(text);
  const result: LoadedProfileLayers = {
    layers: profile.file?.layers ?? [],
    sources: [path],
    issues: profile.issues,
  };
  if (profile.file?.profile) result.edition = profile.file.profile;
  return result;
}

/** Собирает слои home → project из файлов профиля и манифеста. */
export function loadProfileLayers(input: {
  configDir: string;
  projectDir: string;
}): LoadedProfileLayers {
  const layers: ConfigProfileLayer[] = [];
  const sources: string[] = [];
  const issues: ConfigProfileIssue[] = [];
  let edition: string | undefined;
  for (const path of [
    join(input.configDir, "config-profile.json"),
    join(projectMmaDir(input.projectDir), "config-profile.json"),
    join(projectMmaDir(input.projectDir), "build.yaml"),
  ]) {
    if (!existsSync(path)) continue;
    const loaded = readProfileLayers(path);
    layers.push(...loaded.layers);
    sources.push(...loaded.sources);
    issues.push(...loaded.issues);
    if (loaded.edition) edition = loaded.edition;
  }
  const result: LoadedProfileLayers = { layers, sources, issues };
  if (edition) result.edition = edition;
  return result;
}

/** Человекочитаемая сводка ошибок без значений секретов. */
export function formatProfileIssues(issues: readonly ConfigProfileIssue[]): string {
  return issues.map((issue) => `${issue.path} [${issue.code}] ${issue.message}`).join("; ");
}

export interface BootProfileResult {
  applied: boolean;
  revision: string | null;
  layers: ConfigProfileLayer[];
  attribution: Record<string, ConfigAttribution>;
  edition?: string;
}

/**
 * Boot-шов: применяет слои профиля к уже загруженному конфигу **до** того, как
 * модули/контекст его прочитали. Без файлов конфиг не меняется (байтово прежнее
 * поведение). Ошибка слоя — fail closed, а не частичное дерево.
 */
export function applyConfigProfileAtBoot(
  config: AppConfig,
  input: { configDir: string; projectDir: string },
): BootProfileResult {
  // Модульные ключи должны резолвиться до первой записи профиля (INV-21).
  registerModuleConfigKeysAtBoot();
  const loaded = loadProfileLayers(input);
  if (loaded.issues.length > 0) {
    throw new Error(`config profile rejected: ${formatProfileIssues(loaded.issues)}`);
  }
  if (loaded.layers.length === 0) {
    return { applied: false, revision: null, layers: [], attribution: {} };
  }
  const resolved = resolveConfigProfile({ base: config, layers: loaded.layers });
  if (!resolved.ok) {
    throw new Error(`config profile rejected: ${formatProfileIssues(resolved.issues)}`);
  }
  Object.assign(config, resolved.resolution.config);
  const result: BootProfileResult = {
    applied: true,
    revision: resolved.resolution.revision,
    layers: loaded.layers,
    attribution: resolved.resolution.attribution,
  };
  if (loaded.edition) result.edition = loaded.edition;
  return result;
}
