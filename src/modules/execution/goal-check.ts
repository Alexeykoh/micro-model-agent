// Реальный источник фактов для улики о цели (H05, волна 3).
// Только машиночитаемые критерии; свободный критерий остаётся pending —
// отсутствие улики не превращается в вердикт (INV-22).
import { existsSync, readFileSync } from "fs";
import { isAbsolute, relative, resolve } from "path";
import type { PathSecurityConfig } from "../../config/types";
import { resolveCheckPath } from "./check-path";
import { findExistingFile } from "./file-resolve";

/** Путь критерия не может выходить за baseDir — даже в легаси-режиме без security. */
function insideBase(baseDir: string, path: string): boolean {
  const root = resolve(baseDir);
  const rel = relative(root, resolve(root, path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Проверяет критерий цели по фактам на диске. Поддерживает те же kinds, что и
 * `evaluateCriteria` плана: `file-exists:` и `substring-in-file:`.
 * Неизвестный/свободный критерий не считается выполненным.
 */
export function checkGoalCriterion(
  baseDir: string,
  criterion: string,
  security?: PathSecurityConfig,
): boolean {
  const sep = criterion.indexOf(":");
  if (sep <= 0) return false;
  const kind = criterion.slice(0, sep);
  const rest = criterion.slice(sep + 1);

  if (kind === "file-exists") {
    const check = resolveCheckPath(baseDir, rest, undefined, security);
    if (check.blocked || !insideBase(baseDir, check.path)) return false;
    return !!findExistingFile(baseDir, check.path, { mode: "suffix" });
  }

  if (kind === "substring-in-file") {
    const colon = rest.indexOf(":");
    if (colon <= 0) return false;
    const check = resolveCheckPath(baseDir, rest.slice(0, colon), undefined, security);
    if (check.blocked || !insideBase(baseDir, check.path)) return false;
    const file = findExistingFile(baseDir, check.path, { mode: "suffix" });
    if (!file || !existsSync(file)) return false;
    try {
      return readFileSync(file, "utf-8").includes(rest.slice(colon + 1));
    } catch {
      return false;
    }
  }

  return false;
}
