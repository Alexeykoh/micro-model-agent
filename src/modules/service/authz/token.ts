/**
 * Проверка principal-токена control plane (спека 2026-12-01, §3).
 *
 * Формат: `v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1."+payload))>`.
 * Рантайм проверяет подпись, срок и claims локально: в silo нет IdP, а права
 * выдаёт control plane. Токен — assertion о principal, а не замена bearer
 * service-token.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** Версия формата; смена формата — новый префикс, старый отвергается. */
export const TOKEN_PREFIX = "v1";

/** Допустимый рассинхрон часов при проверке `iat` (секунды). */
const CLOCK_SKEW_SECONDS = 60;

/** Тарифы v1. Потолок прав по тарифу — в `scopes.ts`. */
export type Tier = "free" | "pro" | "enterprise";

export const TIERS: readonly Tier[] = ["free", "pro", "enterprise"];

/** Права v1. */
export type Scope = "read" | "write" | "admin";

export const SCOPES: readonly Scope[] = ["read", "write", "admin"];

/** Проверенный principal запроса. */
export interface Principal {
  sub: string;
  tenant?: string;
  tier: Tier;
  scopes: Scope[];
}

/** Причина отказа проверки токена (для аудита; клиенту — без деталей). */
export type PrincipalFailure =
  | "malformed"
  | "bad_signature"
  | "expired"
  | "not_yet_valid"
  | "invalid_claims";

export type PrincipalVerification =
  | { ok: true; principal: Principal }
  | { ok: false; reason: PrincipalFailure };

export function isTier(value: unknown): value is Tier {
  return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

export function isScope(value: unknown): value is Scope {
  return typeof value === "string" && (SCOPES as readonly string[]).includes(value);
}

interface Claims {
  sub: string;
  tenant?: string;
  tier: Tier;
  scopes: Scope[];
  iat?: number;
  exp: number;
}

/** Разбирает payload; `undefined` — невалидные обязательные поля. */
function parseClaims(raw: unknown): Claims | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const sub = typeof o.sub === "string" ? o.sub.trim() : "";
  if (!sub) return undefined;

  const exp = typeof o.exp === "number" && Number.isFinite(o.exp) ? o.exp : undefined;
  if (exp === undefined) return undefined;
  if (o.iat !== undefined && (typeof o.iat !== "number" || !Number.isFinite(o.iat))) {
    return undefined;
  }
  if (o.tier !== undefined && !isTier(o.tier)) return undefined;

  const rawScopes = o.scopes ?? [];
  if (!Array.isArray(rawScopes) || rawScopes.some((s) => typeof s !== "string")) {
    return undefined;
  }
  const scopes = [...new Set(rawScopes.filter(isScope))];

  const tenant =
    typeof o.tenant === "string" && o.tenant.trim() ? o.tenant.trim() : undefined;

  return {
    sub,
    ...(tenant ? { tenant } : {}),
    tier: isTier(o.tier) ? o.tier : "free",
    scopes,
    ...(typeof o.iat === "number" ? { iat: o.iat } : {}),
    exp,
  };
}

/**
 * Проверяет подпись, формат и срок. Подпись сравнивается за константное время;
 * при несовпадении длины короткое замыкание (разная длина base64 — уже отказ).
 */
export function verifyPrincipalToken(
  raw: string,
  secret: string,
  nowMs: number = Date.now(),
): PrincipalVerification {
  const token = raw.trim();
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return { ok: false, reason: "malformed" };
  }
  const [prefix, body, signature] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(signature)) {
    return { ok: false, reason: "malformed" };
  }

  const expected = createHmac("sha256", secret).update(`${prefix}.${body}`).digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: "bad_signature" };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const claims = parseClaims(decoded);
  if (!claims) return { ok: false, reason: "invalid_claims" };

  const now = Math.floor(nowMs / 1000);
  if (now > claims.exp) return { ok: false, reason: "expired" };
  if (claims.iat !== undefined && claims.iat > now + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "not_yet_valid" };
  }

  return {
    ok: true,
    principal: {
      sub: claims.sub,
      ...(claims.tenant ? { tenant: claims.tenant } : {}),
      tier: claims.tier,
      scopes: claims.scopes,
    },
  };
}
