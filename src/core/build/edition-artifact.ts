/**
 * Артефакт edition (W-BC4): манифест + resolved sets + revision/digest.
 *
 * Один формат для `scripts/stage-edition.ts` (пишет) и boot-резолвера
 * (`modules/build/sets.ts` читает `app/edition.json`). Digest считается по
 * каноническому JSON без timestamp, поэтому две сборки одного входа совпадают.
 * Значения секретов в артефакт не попадают: их отсекает валидатор BC0.
 */
import { createHash } from "crypto";
import { canonicalJson, computeRevision } from "../../modules/build/revision";
import type { BuildManifest } from "../../modules/build/types";
import type { EditionSets } from "./sets";

export const EDITION_ARTIFACT_SCHEMA = 1;

export interface EditionArtifact {
  schemaVersion: typeof EDITION_ARTIFACT_SCHEMA;
  edition: string;
  version: string;
  base: string;
  revision: string;
  digest: string;
  manifest: BuildManifest;
  sets: EditionSets;
}

type Unsigned = Omit<EditionArtifact, "digest">;

function digestOf(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

interface DigestInput {
  schemaVersion: number;
  edition: string;
  version: string;
  base: string;
  revision: string;
  manifest: unknown;
  sets: EditionSets;
}

/** Digest артефакта: тот же вход — тот же digest, без времени/пути/порядка ключей. */
export function computeEditionDigest(artifact: DigestInput): string {
  return digestOf({
    schemaVersion: artifact.schemaVersion,
    edition: artifact.edition,
    version: artifact.version,
    base: artifact.base,
    revision: artifact.revision,
    manifest: artifact.manifest,
    sets: artifact.sets,
  });
}

/** Собирает артефакт из уже проверенного манифеста и разрешённых наборов. */
export function buildEditionArtifact(
  manifest: BuildManifest,
  sets: EditionSets,
): EditionArtifact {
  const unsigned: Unsigned = {
    schemaVersion: EDITION_ARTIFACT_SCHEMA,
    edition: manifest.edition,
    version: manifest.version,
    base: manifest.base,
    revision: computeRevision(manifest),
    manifest,
    sets,
  };
  return { ...unsigned, digest: computeEditionDigest(unsigned) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function looksLikeSets(value: unknown): value is EditionSets {
  if (!isRecord(value)) return false;
  return (
    (value.edition === null || typeof value.edition === "string") &&
    isStringArray(value.modules) &&
    isStringArray(value.tools) &&
    isStringArray(value.plugins) &&
    isStringArray(value.commands) &&
    isStringArray(value.panels) &&
    isStringArray(value.surfaces)
  );
}

function isEditionArtifactShape(value: unknown): value is EditionArtifact {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== EDITION_ARTIFACT_SCHEMA) return false;
  const { edition, version, base, revision, digest, manifest, sets } = value;
  if (
    typeof edition !== "string" ||
    typeof version !== "string" ||
    typeof base !== "string" ||
    typeof revision !== "string" ||
    typeof digest !== "string"
  ) {
    return false;
  }
  return isRecord(manifest) && looksLikeSets(sets);
}

/**
 * Проверяет форму и digest прочитанного `edition.json`. Битый/подменённый
 * артефакт — исключение (fail closed), а не «работа без edition».
 */
export function verifyEditionArtifact(value: unknown): EditionArtifact {
  if (!isEditionArtifactShape(value)) {
    throw new Error("edition.json has an unsupported or malformed shape");
  }
  const expected = computeEditionDigest(value);
  if (value.digest !== expected) {
    throw new Error(`edition.json digest mismatch: declared ${value.digest}, computed ${expected}`);
  }
  return value;
}
