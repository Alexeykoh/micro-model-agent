// Deterministic pre-commit guard: package.json dependency specifiers must match
// the root workspace recorded in bun.lock. No registry calls — CI keeps the
// stronger enforcement via `bun install --frozen-lockfile`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonrepair } from "jsonrepair";

const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

export type LockfileMismatch = {
  field: (typeof DEP_FIELDS)[number];
  name: string;
  pkg: string;
  lock: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function depMap(source: unknown, field: (typeof DEP_FIELDS)[number]): Record<string, string> | null {
  if (!isRecord(source)) return null;
  const value = source[field];
  if (!isRecord(value)) return null;
  const result: Record<string, string> = {};
  for (const [name, specifier] of Object.entries(value)) {
    if (typeof specifier === "string") result[name] = specifier;
  }
  return result;
}

/** bun.lock is written with trailing commas, so strict JSON.parse is not enough. */
export function parseLockfile(text: string): unknown {
  return JSON.parse(jsonrepair(text)) as unknown;
}

export function comparePackageAndLock(pkg: unknown, lock: unknown): LockfileMismatch[] {
  const root = isRecord(lock) && isRecord(lock.workspaces) ? lock.workspaces[""] : undefined;
  const mismatches: LockfileMismatch[] = [];
  for (const field of DEP_FIELDS) {
    const fromPkg = depMap(pkg, field);
    const fromLock = depMap(root, field);
    if (fromPkg === null && fromLock === null) continue;
    const names = new Set([...Object.keys(fromPkg ?? {}), ...Object.keys(fromLock ?? {})]);
    for (const name of [...names].sort()) {
      const pkgValue = fromPkg?.[name] ?? "<missing>";
      const lockValue = fromLock?.[name] ?? "<missing>";
      if (pkgValue !== lockValue) mismatches.push({ field, name, pkg: pkgValue, lock: lockValue });
    }
  }
  return mismatches;
}

export function formatMismatches(mismatches: LockfileMismatch[]): string {
  const lines = mismatches.map(
    (m) => `${m.field}.${m.name}: package.json "${m.pkg}" vs bun.lock "${m.lock}"`,
  );
  return [
    "lockfile drift: package.json and bun.lock disagree",
    ...lines,
    "Run `bun install` to regenerate bun.lock and commit it.",
  ].join("\n");
}

if (import.meta.main) {
  const root = process.argv[2] ?? process.cwd();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as unknown;
  const lock = parseLockfile(readFileSync(join(root, "bun.lock"), "utf8"));
  const mismatches = comparePackageAndLock(pkg, lock);
  if (mismatches.length > 0) {
    process.stderr.write(`${formatMismatches(mismatches)}\n`);
    process.exit(1);
  }
}
