/**
 * Подписанный пакет политики (`policy.provider: signed-remote`, BC3).
 *
 * Формат по `enterprise-auth` §7: `version`, `workspace`, `ttl`/`expiresAt`,
 * `tools.allow/deny`, `models.allow`, `dlp.mode`, `limits` и Ed25519
 * `signature`. Подпись проверяется над каноническим payload без `signature`;
 * ключ — PEM в `MMA_POLICY_PUBLIC_KEY` (доставка ключа/ротация — вне BC3).
 *
 * Верификатор чистый: файлов не читает, состояние не меняет. Невалидный,
 * просроченный или подменённый пакет даёт `read-only`, а не «работу по
 * умолчанию» (INV-BC-7/8, enterprise-auth §7).
 */
import { createPublicKey, verify } from "node:crypto";
import { canonicalJson } from "./revision";

export const POLICY_PROVIDER = "signed-remote";

export type PolicyFailureReason =
  | "missing-key"
  | "invalid-key"
  | "bad-signature"
  | "expired"
  | "invalid-package";

/** Состояние managed-политики в процессе: enforce или read-only. */
export interface ManagedPolicyState {
  mode: "enforce" | "read-only";
  provider: typeof POLICY_PROVIDER;
  /** Причина read-only (у enforce отсутствует). */
  reason?: PolicyFailureReason;
  workspace: string | null;
  expiresAt: string | null;
  /** `null` — allowlist не задан; массив — явный список. */
  toolsAllow: string[] | null;
  toolsDeny: string[];
  modelsAllow: string[] | null;
  dlpMode?: string;
  /** Зарезервировано: квоты/limits в BC3 не применяются. */
  limits?: Record<string, unknown>;
}

export interface VerifiedPolicy {
  workspace: string;
  expiresAt: string;
  toolsAllow: string[] | null;
  toolsDeny: string[];
  modelsAllow: string[] | null;
  dlpMode?: string;
  limits?: Record<string, unknown>;
}

export type PolicyVerifyResult =
  | { ok: true; policy: VerifiedPolicy }
  | { ok: false; reason: PolicyFailureReason };

/** Read-only состояние по причине отказа. */
export function readOnlyPolicy(reason: PolicyFailureReason): ManagedPolicyState {
  return {
    mode: "read-only",
    provider: POLICY_PROVIDER,
    reason,
    workspace: null,
    expiresAt: null,
    toolsAllow: null,
    toolsDeny: [],
    modelsAllow: null,
  };
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out = value.filter((item): item is string => typeof item === "string");
  return out.length === value.length ? out : null;
}

function expiresAtOf(payload: Record<string, unknown>): string | null {
  if (typeof payload.expiresAt === "string") {
    return Number.isNaN(Date.parse(payload.expiresAt)) ? null : payload.expiresAt;
  }
  if (typeof payload.ttl === "number" && typeof payload.issuedAt === "string") {
    const issued = Date.parse(payload.issuedAt);
    if (Number.isNaN(issued)) return null;
    return new Date(issued + payload.ttl * 1000).toISOString();
  }
  return null;
}

/** Разбирает payload (без `signature`) в проверяемую политику. */
function parsePayload(payload: Record<string, unknown>): VerifiedPolicy | null {
  if (typeof payload.version !== "number") return null;
  if (typeof payload.workspace !== "string" || payload.workspace.trim() === "") return null;
  const expiresAt = expiresAtOf(payload);
  if (!expiresAt) return null;

  const tools = payload.tools;
  const models = payload.models;
  let toolsAllow: string[] | null = null;
  let toolsDeny: string[] = [];
  if (tools !== undefined) {
    if (typeof tools !== "object" || tools === null || Array.isArray(tools)) return null;
    const record = tools as Record<string, unknown>;
    if (record.allow !== undefined) {
      toolsAllow = stringArray(record.allow);
      if (!toolsAllow) return null;
    }
    if (record.deny !== undefined) {
      const deny = stringArray(record.deny);
      if (!deny) return null;
      toolsDeny = deny;
    }
  }
  let modelsAllow: string[] | null = null;
  if (models !== undefined) {
    if (typeof models !== "object" || models === null || Array.isArray(models)) return null;
    const allow = (models as Record<string, unknown>).allow;
    if (allow !== undefined) {
      modelsAllow = stringArray(allow);
      if (!modelsAllow) return null;
    }
  }

  let dlpMode: string | undefined;
  if (payload.dlp !== undefined) {
    if (typeof payload.dlp !== "object" || payload.dlp === null) return null;
    const mode = (payload.dlp as Record<string, unknown>).mode;
    if (mode !== undefined && typeof mode !== "string") return null;
    if (typeof mode === "string") dlpMode = mode;
  }
  let limits: Record<string, unknown> | undefined;
  if (payload.limits !== undefined) {
    if (typeof payload.limits !== "object" || payload.limits === null) return null;
    limits = payload.limits as Record<string, unknown>;
  }

  const policy: VerifiedPolicy = {
    workspace: payload.workspace,
    expiresAt,
    toolsAllow,
    toolsDeny,
    modelsAllow,
  };
  if (dlpMode) policy.dlpMode = dlpMode;
  if (limits) policy.limits = limits;
  return policy;
}

/**
 * Проверяет подпись и TTL пакета.
 * @param raw распарсенный JSON пакета; @param publicKeyPem PEM Ed25519-ключа;
 * @param now текущий момент (для детерминированных тестов).
 */
export function verifyPolicyPackage(input: {
  raw: unknown;
  publicKeyPem?: string;
  now?: number;
}): PolicyVerifyResult {
  if (!input.publicKeyPem || input.publicKeyPem.trim() === "") {
    return { ok: false, reason: "missing-key" };
  }
  if (typeof input.raw !== "object" || input.raw === null || Array.isArray(input.raw)) {
    return { ok: false, reason: "invalid-package" };
  }
  const record = input.raw as Record<string, unknown>;
  const signature = record.signature;
  if (typeof signature !== "string" || signature.trim() === "") {
    return { ok: false, reason: "invalid-package" };
  }
  const payload: Record<string, unknown> = { ...record };
  delete payload.signature;
  const parsed = parsePayload(payload);
  if (!parsed) return { ok: false, reason: "invalid-package" };

  let key: ReturnType<typeof createPublicKey>;
  try {
    key = createPublicKey(input.publicKeyPem);
  } catch {
    return { ok: false, reason: "invalid-key" };
  }
  let valid = false;
  try {
    valid = verify(
      null,
      Buffer.from(canonicalJson(payload), "utf8"),
      key,
      Buffer.from(signature, "base64"),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad-signature" };

  const now = input.now ?? Date.now();
  if (Date.parse(parsed.expiresAt) <= now) return { ok: false, reason: "expired" };
  return { ok: true, policy: parsed };
}

/** Состояние enforce из проверенного пакета. */
export function enforcedPolicy(policy: VerifiedPolicy): ManagedPolicyState {
  const state: ManagedPolicyState = {
    mode: "enforce",
    provider: POLICY_PROVIDER,
    workspace: policy.workspace,
    expiresAt: policy.expiresAt,
    toolsAllow: policy.toolsAllow,
    toolsDeny: policy.toolsDeny,
    modelsAllow: policy.modelsAllow,
  };
  if (policy.dlpMode) state.dlpMode = policy.dlpMode;
  if (policy.limits) state.limits = policy.limits;
  return state;
}
