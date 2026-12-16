// Аудит-лог: запись действий агента в audit.jsonl (глобально или в каталог сессии).
import { existsSync, mkdirSync, appendFileSync } from "fs";
import { globalAuditNotifier } from "./audit-notifier";
import { emitSecurityEvent, securityEventFromAudit } from "./security-events";
import { auditLogFile, globalLogsDir } from "../../config/paths";

/** Запись аудита: кто/что/когда, успех, причина блокировки. */
export interface AuditLogEntry {
  timestamp: string;
  sessionId?: string;
  action:
    | "tool_call"
    | "file_read"
    | "file_write"
    | "file_delete"
    | "bash_command"
    | "network_request"
    | "security_block"
    | "security_approval"
    | "dlp_redaction"
    | "dlp_audit";
  tool?: string;
  path?: string;
  command?: string;
  url?: string;
  success: boolean;
  details?: string;
  reason?: string; // причина блокировки (для security_block)
}

let _globalAuditDir = globalLogsDir();
let _defaultSessionDir: string | null = null;
/** Каталог аудита по сессиям: параллельные раннеры пишут каждый в свой. */
const _sessionDirs = new Map<string, string>();

function ensureDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

/** Каталог аудита для сессии. */
function getAuditDir(sessionId?: string): string {
  if (sessionId) {
    const dir = _sessionDirs.get(sessionId);
    if (dir) return dir;
  }
  return _defaultSessionDir ?? _globalAuditDir;
}

/**
 * Назначить каталог аудита для сессии: записи с этим `sessionId` идут туда.
 * Без `sessionId` — каталог по умолчанию (одно-сессионный CLI-режим).
 * @param dir каталог; @param sessionId id сессии (опционально).
 */
export function setAuditSessionDir(dir: string, sessionId?: string): void {
  ensureDir(dir);
  if (sessionId) _sessionDirs.set(sessionId, dir);
  else _defaultSessionDir = dir;
}

/**
 * Сбросить каталог сессии — записи снова идут в каталог по умолчанию.
 * Без `sessionId` — сброс дефолтного каталога (legacy).
 * @param sessionId id сессии (опционально).
 */
export function clearAuditSessionDir(sessionId?: string): void {
  if (sessionId) _sessionDirs.delete(sessionId);
  else _defaultSessionDir = null;
}

/** Назначить глобальный каталог аудита (когда каталог сессии не активен). */
export function setGlobalAuditDir(dir: string): void {
  _globalAuditDir = dir;
  ensureDir(dir);
}

/**
 * Записать запись аудита в audit.jsonl и уведомить notifier.
 * Каталог резолвится по `entry.sessionId` (параллельные сессии не смешиваются).
 * Ошибки записи/уведомления глушатся — аудит не должен ронять агента.
 */
export function logAudit(entry: AuditLogEntry): void {
  const dir = getAuditDir(entry.sessionId);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  try {
    const logEntry = JSON.stringify(entry);
    appendFileSync(auditLogFile(dir), `${logEntry}\n`, "utf8");
  } catch {
    // молча: невозможность записи не должна ломать агента
  }

  // Уведомить нотификатор аудита, если включён
  try {
    globalAuditNotifier.notify(entry);
  } catch {
    // молча: падение нотификации не должно ломать агента
  }

  // Живой журнал защиты (U22): не зависит от конфига нотификатора.
  try {
    const ev = securityEventFromAudit(entry);
    if (ev) emitSecurityEvent(ev);
  } catch {
    // молча: журнал не должен ломать агента
  }
}

/** Залогировать вызов тула. */
export function logToolCall(
  sessionId: string | undefined,
  tool: string,
  success: boolean,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "tool_call",
    tool,
    success,
    details,
  });
}

/** Залогировать запись файла. */
export function logFileWrite(
  sessionId: string | undefined,
  path: string,
  success: boolean,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "file_write",
    path,
    success,
    details,
  });
}

/** Залогировать удаление файла. */
export function logFileDelete(
  sessionId: string | undefined,
  path: string,
  success: boolean,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "file_delete",
    path,
    success,
    details,
  });
}

/** Залогировать выполнение bash-команды. */
export function logBashCommand(
  sessionId: string | undefined,
  command: string,
  success: boolean,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "bash_command",
    command,
    success,
    details,
  });
}

/** Залогировать сетевой запрос. */
export function logNetworkRequest(
  sessionId: string | undefined,
  url: string,
  success: boolean,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "network_request",
    url,
    success,
    details,
  });
}

/** Залогировать срабатывание security-блока. */
export function logSecurityBlock(
  sessionId: string | undefined,
  _action:
    "tool_call" | "file_read" | "file_write" | "file_delete" | "bash_command" | "network_request",
  reason: string,
  details?: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "security_block",
    success: false,
    reason,
    details,
  });
}

/** Залогировать потребление одноразового разрешения `approve`. */
export function logSecurityApproval(
  sessionId: string | undefined,
  token: string,
  action: string,
  path: string,
  toolCallId: string,
): void {
  logAudit({
    timestamp: new Date().toISOString(),
    sessionId,
    action: "security_approval",
    path,
    success: true,
    reason: `approval ${token} consumed`,
    details: `${action} (tool call ${toolCallId})`,
  });
}
