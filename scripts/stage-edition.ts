/**
 * Собирает edition-поставку (W-BC4): валидирует `.mma/build.yaml` через BC0,
 * разрешает наборы через BC2 и кладёт в артефакт `edition.json` (манифест +
 * resolved sets + revision/digest) рядом с `app/main.js`.
 *
 * Изменяемые поверхности — только вход и каталог вывода; дефолтный
 * `scripts/stage-release.ts` не затронут. Digest детерминирован: одинаковый
 * манифест даёт одинаковый `edition.json`, без timestamp в хэше.
 *
 * Использование:
 *   bun run scripts/stage-edition.ts --edition core-only
 *   bun run scripts/stage-edition.ts --manifest .mma/build.yaml --out release/editions/custom
 */
import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEditionArtifact } from "../src/core/build/edition-artifact";
import { resolveEditionSets, type EditionCatalogExtras } from "../src/core/build/sets";
import { buildCommandCatalog } from "../src/core/commands/spec";
import {
  checkBuildManifest,
  defaultBuildCatalog,
  type BuildManifest,
} from "../src/modules/build";
import { buildStage } from "./stage-release";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface StageEditionOptions {
  /** Явный путь к манифесту; приоритетнее `edition`. */
  manifestPath?: string;
  /** Имя edition: `editions/<name>.yaml`. */
  edition?: string;
  /** Куда положить распакованный артефакт; по умолчанию `release/editions/<edition>`. */
  outDir?: string;
  distDir?: string;
  /** Тестовый шов: каталог команд/панелей вместо боевых реестров. */
  extras?: EditionCatalogExtras;
}

export interface StageEditionResult {
  edition: string;
  revision: string;
  digest: string;
  outDir: string;
  editionJsonPath: string;
}

/** Боевые extras: те же реестры, что у CLI/веба. */
async function defaultExtras(): Promise<EditionCatalogExtras> {
  return {
    commands: buildCommandCatalog().map((command) => ({
      name: command.name,
      surfaces: command.surfaces,
    })),
    panels: (await readPanelIds()).map((id) => ({ id })),
  };
}

/**
 * Id панелей из `PANEL_SECTIONS` (single source of truth). Файл — фронтенд с
 * DOM-импортами, поэтому читаем объявление как текст, а не исполняем его.
 */
async function readPanelIds(): Promise<string[]> {
  const file = join(root, "src/modules/webui/assets/js/settings/controls.ts");
  const text = await readFile(file, "utf8");
  const block = /export const PANEL_SECTIONS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(text)?.[1];
  if (!block) throw new Error("stage-edition: cannot read PANEL_SECTIONS from controls.ts");
  const ids = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*): \[/gm)].map((match) => match[1]);
  if (ids.length === 0) throw new Error("stage-edition: PANEL_SECTIONS has no panels");
  return ids;
}

function formatIssues(issues: readonly { path: string; code: string; message: string }[]): string {
  return issues.map((issue) => `${issue.path} [${issue.code}] ${issue.message}`).join("; ");
}

async function readPackageVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  return typeof pkg.version === "string" ? pkg.version : "0.0.0";
}

function resolveManifestPath(opts: StageEditionOptions): string {
  if (opts.manifestPath) return opts.manifestPath;
  if (opts.edition) return join(root, "editions", `${opts.edition}.yaml`);
  throw new Error("stage-edition: pass --edition <name> or --manifest <path>");
}

async function loadCheckedManifest(path: string): Promise<BuildManifest> {
  if (!existsSync(path)) throw new Error(`stage-edition: manifest not found: ${path}`);
  const text = await readFile(path, "utf8");
  const catalog = defaultBuildCatalog();
  const { manifest, report } = checkBuildManifest({ text, path, catalog });
  if (!manifest || !report.ok) {
    throw new Error(`stage-edition: manifest rejected: ${formatIssues(report.issues)}`);
  }
  return manifest;
}

/** Собирает артефакт и возвращает метаданные; при ошибке каталог не заменяется. */
export async function stageEdition(opts: StageEditionOptions = {}): Promise<StageEditionResult> {
  const manifestPath = resolveManifestPath(opts);
  const manifest = await loadCheckedManifest(manifestPath);
  const catalog = defaultBuildCatalog();
  const sets = resolveEditionSets(manifest, catalog, opts.extras ?? (await defaultExtras()));
  const artifact = buildEditionArtifact(manifest, sets);

  const outDir = opts.outDir ?? join(root, "release", "editions", manifest.edition);
  const stage = `${outDir}.staging`;
  const previous = `${outDir}.old`;
  const version = await readPackageVersion();
  const distDir = opts.distDir ?? join(root, "dist");

  await rm(stage, { recursive: true, force: true });
  await rm(previous, { recursive: true, force: true });
  try {
    await buildStage(stage, version, { distDir });
    const editionJsonPath = join(stage, "edition.json");
    await writeFile(editionJsonPath, `${JSON.stringify(artifact, null, 2)}\n`);
    // Swap: старый артефакт не удаляется до успешной сборки, поэтому провал
    // staging не уничтожает предыдущую поставку.
    if (existsSync(outDir)) await rename(outDir, previous);
    try {
      await rename(stage, outDir);
    } catch (error) {
      if (existsSync(previous) && !existsSync(outDir)) await rename(previous, outDir);
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    return {
      edition: artifact.edition,
      revision: artifact.revision,
      digest: artifact.digest,
      outDir,
      editionJsonPath: join(outDir, "edition.json"),
    };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

interface CliArgs extends StageEditionOptions {
  json: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const parsed: CliArgs = { json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = (): string => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(`stage-edition: ${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === "--manifest") parsed.manifestPath = value();
    else if (arg === "--edition") parsed.edition = value();
    else if (arg === "--out") parsed.outDir = value();
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "usage: bun run scripts/stage-edition.ts --edition <name> | --manifest <path> [--out <dir>] [--json]\n",
      );
      process.exit(0);
    } else throw new Error(`stage-edition: unknown argument ${arg}`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const result = await stageEdition(args);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `[edition] ${result.edition} -> ${result.outDir}  revision=${result.revision}  digest=${result.digest}\n`,
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
