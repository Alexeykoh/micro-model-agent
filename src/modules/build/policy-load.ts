/**
 * Привязка подписанной политики на границе запуска (BC3).
 *
 * `policy.provider: signed-remote` + `ref` — локальный путь к пакету
 * (сетевая доставка и управление ключом — enterprise/BC4). Файл читается
 * один раз на старте; результат фиксируется в `policy-runtime`. Любой отказ
 * (нет пакета/ключа, битая подпись, просрочка) даёт `read-only` и причину
 * для аудита, а не «работу по умолчанию».
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  enforcedPolicy,
  readOnlyPolicy,
  verifyPolicyPackage,
  type ManagedPolicyState,
  type PolicyFailureReason,
} from "./policy";
import { setActiveManagedPolicy } from "./policy-runtime";
import { parseBuildYaml, readBuildManifest } from "./schema";
import { findBuildManifest } from "./sets";
import type { BuildIssue, BuildManifest } from "./types";

export interface PolicyLoadResult {
  /** `null` — манифеста политики нет (дефолтный путь не меняется). */
  state: ManagedPolicyState | null;
  /** Причина read-only для записи в `app.jsonl` (INV-15). */
  audit: { operation: string; reason: PolicyFailureReason; message: string } | null;
}

function failure(reason: PolicyFailureReason, message: string): PolicyLoadResult {
  const state = readOnlyPolicy(reason);
  setActiveManagedPolicy(state);
  return {
    state,
    audit: { operation: "build.policy_verify", reason, message },
  };
}

/** Путь пакета: абсолютный или относительно workspace. */
export function resolvePolicyPackagePath(ref: string, projectDir: string): string {
  return isAbsolute(ref) ? ref : join(projectDir, ref);
}

/** Привязывает политику из нормализованного манифеста (чистый тест-шов). */
export function bindPolicyFromManifest(
  manifest: BuildManifest,
  input: { projectDir: string; publicKeyPem?: string; now?: number; readFile?: (path: string) => string },
): PolicyLoadResult {
  if (manifest.policy.provider !== "signed-remote") {
    setActiveManagedPolicy(null);
    return { state: null, audit: null };
  }
  const ref = manifest.policy.ref;
  if (!ref) return failure("invalid-package", "signed-remote policy has no ref");
  const path = resolvePolicyPackagePath(ref, input.projectDir);
  const read = input.readFile ?? ((file: string) => readFileSync(file, "utf-8"));
  let text: string;
  try {
    text = read(path);
  } catch {
    return failure("invalid-package", `policy package not readable: ${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return failure("invalid-package", `policy package is not JSON: ${path}`);
  }
  const verified = verifyPolicyPackage({
    raw,
    publicKeyPem: input.publicKeyPem,
    now: input.now,
  });
  if (!verified.ok) {
    return failure(verified.reason, `policy rejected (${verified.reason}): ${path}`);
  }
  const state = enforcedPolicy(verified.policy);
  setActiveManagedPolicy(state);
  return { state, audit: null };
}

function readManifest(path: string): { manifest: BuildManifest | null; issues: BuildIssue[] } {
  const parsed = parseBuildYaml(readFileSync(path, "utf-8"));
  const issues: BuildIssue[] = [...parsed.issues];
  const manifest = readBuildManifest(parsed.value, issues);
  return { manifest, issues };
}

function formatIssues(issues: readonly BuildIssue[]): string {
  return issues.map((issue) => `${issue.path} [${issue.code}] ${issue.message}`).join("; ");
}

/**
 * Boot-шов: находит `.mma/build.yaml` и привязывает политику, если она
 * объявлена. Ошибка пакета не останавливает старт — она даёт read-only и
 * audit-запись; блокирующий отказ произойдёт на первом мутирующем действии.
 */
export function loadManagedPolicyAtBoot(input: {
  configDir: string;
  projectDir: string;
  publicKeyPem?: string;
  now?: number;
}): PolicyLoadResult {
  const path = findBuildManifest(input.projectDir, input.configDir);
  if (!path) {
    setActiveManagedPolicy(null);
    return { state: null, audit: null };
  }
  let manifest: BuildManifest | null = null;
  try {
    const read = readManifest(path);
    manifest = read.manifest;
    if (!manifest) {
      return failure("invalid-package", `build manifest invalid: ${formatIssues(read.issues)}`);
    }
  } catch {
    return failure("invalid-package", `build manifest not readable: ${path}`);
  }
  return bindPolicyFromManifest(manifest, {
    projectDir: input.projectDir,
    publicKeyPem: input.publicKeyPem,
    now: input.now,
  });
}

/** Public key из окружения; отсутствует — верификатор вернёт `missing-key`. */
export function policyPublicKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.MMA_POLICY_PUBLIC_KEY;
  return value && value.trim() !== "" ? value : undefined;
}

/** Читает пакет по пути (для smoke/тестов); отсутствие — `null`. */
export function readPolicyPackage(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}
