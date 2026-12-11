/**
 * Собирает `release/latest.json` из фрагментов `release/<key>.json`,
 * которые пишет stage-release.ts на каждой платформе. Запускается финальным
 * job'ом релизного workflow (после скачивания всех фрагментов).
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReleaseArtifact, ReleasePlatformKey } from "../src/modules/updater/release.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const defaultOutDir = join(root, "release");

interface Fragment extends ReleaseArtifact {
  key: ReleasePlatformKey;
  version: string;
}

export interface LatestManifest {
  version: string;
  releasedAt: string;
  artifacts: Partial<Record<ReleasePlatformKey, ReleaseArtifact>>;
}

/**
 * Читает все фрагменты (кроме latest.json) и сливает в карту артефактов.
 * Фрагмент обязан нести версию из `package.json`: смешанные версии в одном
 * `latest.json` — ошибка сборки, а не «последний фрагмент победил».
 */
export async function loadFragments(
  outDir: string,
  expectedVersion: string,
): Promise<{
  artifacts: Partial<Record<ReleasePlatformKey, ReleaseArtifact>>;
  version: string;
}> {
  const files = (await readdir(outDir)).filter(
    (f) => f.endsWith(".json") && f !== "latest.json",
  );
  const artifacts: Partial<Record<ReleasePlatformKey, ReleaseArtifact>> = {};
  for (const f of files) {
    const frag = JSON.parse(await readFile(join(outDir, f), "utf8")) as Fragment;
    if (frag.version !== expectedVersion) {
      throw new Error(
        `release fragment ${f} has version ${frag.version ?? "<missing>"}, expected ${expectedVersion}`,
      );
    }
    const artifact = toArtifact(frag);
    if (!artifact) continue;
    artifacts[frag.key] = artifact;
  }
  return { artifacts, version: expectedVersion };
}

/** Превращает фрагмент в артефакт, либо null для неполной записи. */
function toArtifact(frag: Fragment): ReleaseArtifact | null {
  if (!frag.key || !frag.sha256) return null;
  return { url: frag.url, sha256: frag.sha256, size: frag.size };
}

/** Собирает и пишет `latest.json`; версия берётся из `package.json`. */
export async function buildLatestManifest(outDir = defaultOutDir): Promise<LatestManifest> {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const { artifacts, version } = await loadFragments(outDir, pkg.version);
  if (Object.keys(artifacts).length === 0) {
    throw new Error("no release fragments found in release/*.json");
  }
  const manifest: LatestManifest = {
    version,
    releasedAt: new Date().toISOString(),
    artifacts,
  };
  await writeFile(join(outDir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function main(): Promise<void> {
  const manifest = await buildLatestManifest();
  process.stdout.write(
    `[manifest] latest.json v${manifest.version} — ${Object.keys(manifest.artifacts).join(", ")}\n`,
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
