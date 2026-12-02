/**
 * `mma build apply|rollback` (W-BC1): применение слоёв config profile и откат
 * к предыдущему снимку. Только вне хода; эффекты — один раз на границе.
 * Дамп `--json` содержит атрибуцию и redaction секретов (INV-BC-6).
 */
import type { Command } from "commander";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/config";
import { globalMmaDir } from "../config/paths";
import { redactConfigSecrets } from "../config/redact";
import {
  applyConfigProfile,
  readProfileState,
  rollbackConfigProfile,
} from "../config/profile-state";
import type { ConfigAttribution, ConfigProfileIssue } from "../config/profile-types";
import { t } from "../i18n/index";
import {
  findProfileFile,
  profileCandidates,
  readProfileLayers,
} from "../modules/build/profile";
import { errMsg } from "../utils/error";

export interface ProfileCommandOutput {
  line(text: string): void;
  json(value: unknown): void;
}

/** Шов CLI: вывод и код возврата подменяются в тестах. */
export interface ProfileCommandDeps {
  output: ProfileCommandOutput;
  fail: (message: string, code?: number) => void;
  setExitCode: (code: number) => void;
}

function isJson(program: Command): boolean {
  return program.opts<{ json?: boolean }>().json === true;
}

function projectDir(program: Command): string {
  return program.opts<{ dir?: string }>().dir ?? process.cwd();
}

function issueLines(issues: readonly ConfigProfileIssue[]): string[] {
  return issues.map((issue) =>
    t("cli.build.issue", { code: issue.code, path: issue.path, message: issue.message }),
  );
}

function attributionLines(attribution: Record<string, ConfigAttribution>): string[] {
  return Object.keys(attribution)
    .sort()
    .map((key) => {
      const owner = attribution[key];
      return t("cli.build.attribution", {
        key,
        id: owner.layerId,
        origin: owner.origin,
        order: String(owner.order),
        source: owner.source,
      });
    });
}

function defaultProfilePath(program: Command): string | null {
  return findProfileFile(projectDir(program), globalMmaDir());
}

function applyHandler(program: Command, deps: ProfileCommandDeps, arg?: string): void {
  const configDir = globalMmaDir();
  const path = arg ?? defaultProfilePath(program);
  const fallback = profileCandidates(projectDir(program), configDir)[0];
  if (!path) {
    deps.fail(t("cli.build.no_profile", { path: fallback }), 2);
    return;
  }
  if (!existsSync(path)) {
    deps.fail(t("cli.build.io_error", { path, error: "not found" }), 2);
    return;
  }
  let loaded: ReturnType<typeof readProfileLayers>;
  try {
    loaded = readProfileLayers(path);
  } catch (error) {
    deps.fail(t("cli.build.io_error", { path, error: errMsg(error) }), 2);
    return;
  }
  if (loaded.issues.length > 0) {
    for (const line of issueLines(loaded.issues)) deps.output.line(line);
    deps.setExitCode(1);
    return;
  }
  const { config } = loadConfig({
    configDir,
    projectConfigPath: join(projectDir(program), ".mmrc"),
  });
  const result = applyConfigProfile({
    base: config,
    layers: loaded.layers,
    configDir,
    configPath: join(configDir, "config.json"),
  });
  if (!result.ok || !result.resolution) {
    for (const line of issueLines(result.issues)) deps.output.line(line);
    deps.setExitCode(1);
    return;
  }
  if (isJson(program)) {
    deps.output.json({
      ok: true,
      path,
      revision: result.revision,
      previous: result.previousRevision,
      layers: result.resolution.layers,
      attribution: result.resolution.attribution,
      effects: result.resolution.effects,
      values: redactConfigSecrets(result.resolution.config),
    });
    return;
  }
  deps.output.line(
    t("cli.build.profile_applied", {
      path,
      revision: result.revision ?? "—",
      previous: result.previousRevision ?? "—",
    }),
  );
  const view = {
    attribution: result.resolution.attribution,
  };
  for (const line of attributionLines(view.attribution)) deps.output.line(line);
}

function rollbackHandler(program: Command, deps: ProfileCommandDeps): void {
  const configDir = globalMmaDir();
  const state = readProfileState(configDir);
  if (!state) {
    deps.fail(t("cli.build.rollback_no_state"), 2);
    return;
  }
  const { config } = loadConfig({
    configDir,
    projectConfigPath: join(projectDir(program), ".mmrc"),
  });
  const result = rollbackConfigProfile({
    config,
    configDir,
    configPath: join(configDir, "config.json"),
  });
  if (!result.ok) {
    for (const line of issueLines(result.issues)) deps.output.line(line);
    deps.setExitCode(1);
    return;
  }
  if (isJson(program)) {
    deps.output.json({
      ok: true,
      from: state.appliedRevision,
      to: result.revision,
      effects: result.effects,
      values: redactConfigSecrets(config),
    });
    return;
  }
  deps.output.line(
    t("cli.build.profile_rolled_back", {
      from: state.appliedRevision,
      to: result.revision ?? "—",
    }),
  );
}

/** Регистрирует `apply`/`rollback` на уже созданной команде `build`. */
export function registerBuildProfileCommands(
  build: Command,
  program: Command,
  deps: ProfileCommandDeps,
): void {
  build
    .command("apply")
    .argument("[path]", t("cli.build.profile_path_arg"))
    .description(t("cli.build.apply_description"))
    .action((path?: string) => applyHandler(program, deps, path));
  build
    .command("rollback")
    .description(t("cli.build.rollback_description"))
    .action(() => rollbackHandler(program, deps));
}
