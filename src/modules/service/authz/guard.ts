/**
 * Guard service API: проверенный principal → tier/scopes → решение allow/deny
 * (спека 2026-12-01, §3–§7).
 *
 * Вызывается server'ом после bearer-аутентификации и сверки `X-Mma-Tenant` и до
 * диспатча маршрута. Enforcement выключен (`service.authz.enforce=false`) —
 * legacy silo-поведение без principal-токена.
 */
import type { IncomingMessage } from "node:http";
import { defaultOutputBus } from "../../../output";
import type { ProblemType } from "../runtime/problem";
import type { AgentServiceState } from "../state";
import { effectiveScopes, requiredScope } from "./scopes";
import type { Principal, PrincipalFailure } from "./token";
import { verifyPrincipalToken } from "./token";

/** Заголовок assertion'а control plane; не пересекается с `Authorization`. */
export const PRINCIPAL_TOKEN_HEADER = "x-mma-principal-token";

/** Метки аудита: только идентификаторы и причина, без токена/подписи/секрета. */
export interface AuthzLabels {
  path: string;
  reason: string;
  tenant?: string;
  principal?: string;
  tier?: string;
  scope?: string;
}

/** Отказ guard'а: problem+json и метки для аудита. */
export interface AuthzRejection {
  status: 401 | 403;
  type: ProblemType;
  title: string;
  detail: string;
  labels: AuthzLabels;
}

export type AuthzDecision =
  | { allowed: true; principal?: Principal }
  | { allowed: false; rejection: AuthzRejection };

/**
 * Проверенный principal текущего запроса. WeakMap, а не поле на запросе: не
 * расширяем чужой тип и не протаскиваем токен через хендлеры.
 */
const requestPrincipals = new WeakMap<IncomingMessage, Principal>();

/** Principal, привязанный guard'ом к запросу (для tenant-контекста задачи). */
export function requestPrincipal(req: IncomingMessage): Principal | undefined {
  return requestPrincipals.get(req);
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function labelsOf(
  pathname: string,
  reason: string,
  extra: Omit<AuthzLabels, "path" | "reason"> = {},
): AuthzLabels {
  return { path: pathname, reason, ...extra };
}

function unauthorized(pathname: string, reason: string, detail: string): AuthzDecision {
  return {
    allowed: false,
    rejection: {
      status: 401,
      type: "unauthorized",
      title: "unauthorized",
      detail,
      labels: labelsOf(pathname, reason),
    },
  };
}

function forbidden(
  pathname: string,
  reason: string,
  detail: string,
  labels: Omit<AuthzLabels, "path" | "reason">,
): AuthzDecision {
  return {
    allowed: false,
    rejection: {
      status: 403,
      type: reason === "tenant_mismatch" ? "tenantMismatch" : "forbidden",
      title: reason === "tenant_mismatch" ? "tenant does not match this process" : "forbidden",
      detail,
      labels: labelsOf(pathname, reason, labels),
    },
  };
}

/** Человеческий detail по причине отказа подписи (без oracle'а на секрет). */
function tokenDetail(reason: PrincipalFailure): string {
  return reason === "expired" ? "principal token has expired" : "principal token is invalid";
}

/**
 * Решает, можно ли исполнить запрос. Читает флаг enforcement из живого конфига:
 * выключение/включение через `/v1/host/config` действует сразу.
 */
export function authorizeRequest(
  req: IncomingMessage,
  s: AgentServiceState,
  method: string,
  pathname: string,
  nowMs: number = Date.now(),
): AuthzDecision {
  if (!s.config.service.authz?.enforce) return { allowed: true };

  // Fail closed: включённый enforcement без секрета не «работает по старым
  // правилам», а отвергает всё (старт-валидация ловит это раньше).
  const secret = s.principalSecret;
  if (!secret) return unauthorized(pathname, "missing_secret", "authorization is not configured");

  const raw = headerValue(req, PRINCIPAL_TOKEN_HEADER);
  if (!raw) return unauthorized(pathname, "missing_token", "principal token required");

  const verified = verifyPrincipalToken(raw, secret, nowMs);
  if (!verified.ok) {
    return unauthorized(pathname, verified.reason, tokenDetail(verified.reason));
  }

  const principal = verified.principal;
  const processTenant = s.tenant.tenantId;
  const tokenTenant = principal.tenant;
  const tenantMatches = processTenant ? tokenTenant === processTenant : tokenTenant === undefined;
  if (!tenantMatches) {
    return forbidden(
      pathname,
      "tenant_mismatch",
      "tenant does not match this process",
      {
        tenant: processTenant ?? tokenTenant,
        principal: principal.sub,
        tier: principal.tier,
      },
    );
  }

  const needed = requiredScope(method, pathname);
  const granted = effectiveScopes(principal.tier, principal.scopes);
  if (!granted.includes(needed)) {
    return forbidden(pathname, "forbidden_scope", `required scope: ${needed}`, {
      ...(processTenant ? { tenant: processTenant } : {}),
      principal: principal.sub,
      tier: principal.tier,
      scope: needed,
    });
  }

  requestPrincipals.set(req, principal);
  return { allowed: true, principal };
}

/**
 * Аудит отказа: одна warn-запись с метками. Сырой токен и секрет сюда не
 * попадают — только path/reason/tenant/principal/tier/scope.
 */
export function auditAuthzDenial(labels: AuthzLabels): void {
  defaultOutputBus.log(
    "warn",
    "module:service",
    `authz denied: ${labels.reason} ${labels.path}`,
    { ...labels },
  );
}
