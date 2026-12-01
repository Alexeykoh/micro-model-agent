/**
 * Маршруты → required scope и потолки прав по тарифу (спека 2026-12-01, §4–§5).
 *
 * Классификация живёт здесь одной таблицей: хендлеры не решают, какой scope им
 * нужен, — иначе один маршрут забыл бы проверку, а другой проверял бы дважды.
 */
import type { Scope, Tier } from "./token";
import { SCOPES } from "./token";

/** Потолок прав тарифа. Tier сужает scopes токена, но не расширяет их. */
export const TIER_SCOPE_CAPS: Record<Tier, readonly Scope[]> = {
  free: ["read"],
  pro: ["read", "write"],
  enterprise: ["read", "write", "admin"],
};

/**
 * Префиксы admin-мутаций: конфиг/сетап/апдейт/провайдеры/плагины/MCP процесса.
 * `GET` по ним — обычный `read` (проверяется раньше по методу).
 */
const ADMIN_WRITE_PREFIXES = [
  "/v1/host/config",
  "/v1/host/setup",
  "/v1/host/update",
  "/v1/host/providers",
  "/v1/host/plugins",
  "/v1/host/reload/plugins",
  "/v1/host/mcp",
] as const;

/** Scopes токена ∩ потолок тарифа, в каноническом порядке. */
export function effectiveScopes(tier: Tier, granted: readonly Scope[]): Scope[] {
  const cap = new Set<Scope>(TIER_SCOPE_CAPS[tier]);
  return SCOPES.filter((scope) => cap.has(scope) && granted.includes(scope));
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Минимальный scope маршрута. Открытые пути сюда не попадают — их отсекает
 * server до вызова guard. Неизвестный не-GET маршрут требует `write`
 * (fail closed, а не «раз мы не знаем — пропускаем»).
 */
export function requiredScope(method: string, pathname: string): Scope {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return "read";
  if (ADMIN_WRITE_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) return "admin";
  return "write";
}
