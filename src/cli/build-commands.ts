// `mma build describe|validate` (W-BC0): read-only контракт сборки.
// Команды не применяют конфиг и не создают сессию: только схема, ссылки,
// версия и упорядоченные слои. Спека — docs/specs/2026-11-26-build-composition-design.md §6/§10.
import type { Command } from "commander";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { t } from "../i18n/index";
import { getDefaultChannel, writeMachineJson } from "../output";
import {
  defaultBuildCatalog,
  describeBuildManifest,
  describeEditionArtifact,
  emptyBuildDescribe,
  findBundledEditionJson,
  readEditionArtifact,
  validateBuildManifest,
  type BuildCatalog,
  type BuildDescribeView,
  type BuildIssue,
  type BuildValidationReport,
} from "../modules/build";
import { errMsg } from "../utils/error";
import { fail, setExitCode } from "./exit-code";
import { registerBuildProfileCommands } from "./build-profile-commands";

/** Куда печатать: подменяется в тестах, без глобального канала. */
export interface BuildCommandOutput {
  line(text: string): void;
  json(value: unknown): void;
}

/** Шов для тестов: файловая система и каталог ссылок подменяются. */
export interface BuildCommandDeps {
  output: BuildCommandOutput;
  fail: (message: string, code?: number) => void;
  setExitCode: (code: number) => void;
  catalog: BuildCatalog;
  manifestExists: (path: string) => boolean;
  readManifest: (path: string) => string;
  defaultManifestPath: (dir?: string) => string;
  /** Встроенный `edition.json` поставки (W-BC4); нет файла — `null`. */
  bundledDescribe?: () => BuildDescribeView | null;
  /** Шов apply/rollback: каталог конфига и журнал событий (BC3). */
  configDir?: string;
  recordEvent?: (event: import("../modules/build/events").BuildEvent) => "session" | "app" | "none";
}

/** Боевые зависимости: workspace `.mma/build.yaml` и реальные реестры. */
export function defaultBuildDeps(): BuildCommandDeps {
  return {
    output: {
      line: (text) => getDefaultChannel().writeLine(text),
      json: (value) => writeMachineJson(value),
    },
    fail,
    setExitCode,
    catalog: defaultBuildCatalog(),
    manifestExists: (path) => existsSync(path),
    readManifest: (path) => readFileSync(path, "utf8"),
    defaultManifestPath: (dir) => join(dir ?? process.cwd(), ".mma", "build.yaml"),
    bundledDescribe: () => {
      const bundled = findBundledEditionJson();
      return bundled ? describeEditionArtifact(readEditionArtifact(bundled), bundled) : null;
    },
  };
}

function isJson(program: Command): boolean {
  return program.opts<{ json?: boolean }>().json === true;
}

/** Строки `code path — detail`: значение секрета сюда не попадает. */
function issueLines(issues: readonly BuildIssue[]): string[] {
  return issues.map((issue) =>
    t("cli.build.issue", { code: issue.code, path: issue.path, message: issue.message }),
  );
}

function listOrDash(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "—";
}

function describeLines(view: BuildDescribeView): string[] {
  if (!view.active && view.edition === null) {
    return [t("cli.build.no_manifest", { path: view.manifestPath })];
  }
  const lines = [
    t("cli.build.describe_title", { edition: view.edition ?? "—" }),
    t("cli.build.manifest", { path: view.manifestPath }),
    t("cli.build.revision", { revision: view.revision ?? "—" }),
    t("cli.build.base", { base: view.base ?? "—" }),
    t("cli.build.modules", {
      include: listOrDash(view.modules.include),
      exclude: listOrDash(view.modules.exclude),
    }),
    t("cli.build.tools", {
      tags: listOrDash(view.tools.tags),
      deny: listOrDash(view.tools.deny),
    }),
    t("cli.build.plugins", {
      bundles: listOrDash(view.plugins.bundles),
      allowlist: listOrDash(view.plugins.allowlist),
    }),
    t("cli.build.surfaces", { surfaces: listOrDash(view.surfaces) }),
  ];
  if (view.policy) {
    lines.push(
      t("cli.build.policy", {
        provider: view.policy.provider,
        ref: view.policy.ref ?? "—",
      }),
    );
  }
  for (const layer of view.layers) {
    lines.push(
      t("cli.build.layer", {
        id: layer.id,
        order: String(layer.order),
        origin: layer.origin,
        source: layer.source,
        fingerprint: layer.fingerprint,
        keys: listOrDash(layer.keys),
      }),
    );
  }
  return lines;
}

interface HandlerContext {
  program: Command;
  deps: BuildCommandDeps;
  path?: string;
}

type BuildHandler = (ctx: HandlerContext) => Promise<void>;

/** Загружает манифест или возвращает `null`, если файла нет; IO — exit 2. */
function loadManifest(
  path: string,
  deps: BuildCommandDeps,
): { text: string | null; failed: boolean } {
  if (!deps.manifestExists(path)) return { text: null, failed: false };
  try {
    return { text: deps.readManifest(path), failed: false };
  } catch (error) {
    deps.fail(t("cli.build.io_error", { path, error: errMsg(error) }), 2);
    return { text: null, failed: true };
  }
}

const HANDLERS: Record<"describe" | "validate", BuildHandler> = {
  describe: async ({ program, deps }) => {
    const dir = program.opts<{ dir?: string }>().dir;
    const path = deps.defaultManifestPath(dir);
    const loaded = loadManifest(path, deps);
    if (loaded.failed) return;
    const view =
      loaded.text === null
        ? (deps.bundledDescribe?.() ?? emptyBuildDescribe(path))
        : describeBuildManifest({ text: loaded.text, path, catalog: deps.catalog });
    if (isJson(program)) deps.output.json(view);
    else for (const line of describeLines(view)) deps.output.line(line);
    if (loaded.text !== null && view.issues.length > 0) {
      if (!isJson(program)) for (const line of issueLines(view.issues)) deps.output.line(line);
      deps.setExitCode(1);
    }
  },
  validate: async ({ program, deps, path }) => {
    if (!path) {
      deps.fail(t("cli.build.path_required"), 2);
      return;
    }
    const loaded = loadManifest(path, deps);
    if (loaded.failed) return;
    if (loaded.text === null) {
      deps.fail(t("cli.build.io_error", { path, error: "not found" }), 2);
      return;
    }
    const report: BuildValidationReport = validateBuildManifest({
      text: loaded.text,
      path,
      catalog: deps.catalog,
    });
    if (isJson(program)) deps.output.json(report);
    else {
      deps.output.line(
        t("cli.build.validate_title", {
          path,
          status: report.ok ? t("cli.build.ok") : t("cli.build.failed"),
        }),
      );
      for (const line of issueLines(report.issues)) deps.output.line(line);
    }
    deps.setExitCode(report.ok ? 0 : 1);
  },
};

/** Регистрирует `mma build` и подкоманды через handler-map, без цепочки `if`. */
export function buildBuildCommands(
  program: Command,
  deps: BuildCommandDeps = defaultBuildDeps(),
): void {
  const build = program.command("build").description(t("cli.build.description"));
  const specs = [
    { name: "describe" as const, description: t("cli.build.describe_description") },
    { name: "validate" as const, description: t("cli.build.validate_description") },
  ];
  for (const spec of specs) {
    const command = build.command(spec.name).description(spec.description);
    const withArg =
      spec.name === "validate"
        ? command.argument("[path]", t("cli.build.path_arg"))
        : command;
    withArg.action(async (path?: string) => {
      await HANDLERS[spec.name]({ program, deps, path });
    });
  }
  registerBuildProfileCommands(build, program, deps);
}
