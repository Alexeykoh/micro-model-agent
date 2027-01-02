/**
 * Защита от широких рекурсивных сканов файловой системы через bash.
 *
 * Модель регулярно запускает `Get-ChildItem -Path C:\\,E:\\ -Recurse`,
 * `dir /b /s` из домашней папки или `grep .` по home. Такие команды идут
 * 25–110 секунд, уходят в фон и не дают результата (ses_myeoe4oz,
 * ses_my5wh79m, ses_my9vtemg). Блокируем только заведомо широкие цели;
 * относительные подкаталоги проекта по-прежнему разрешены.
 */
import { homedir } from "os";
import { parse, resolve } from "path";
import { t } from "../i18n/index";
import { WIDE_SCAN_BLOCKED_CODE } from "./tool-result";
import type { ToolContext, ToolResult } from "./types";

const RECURSIVE_RE =
  /\b(?:get-childitem|gci)\b[^\n]*(?:-recurse\b|--recurse\b)|\bdir\b[^\n]*\s\/s\b|\bls\b[^\n]*\s-r\b|\bfind\b[^\n]*\s(?:\.|-name)\b|\b(?:grep|rg)\b[^\n]*\s(?:-r|-R|--recursive)\b|\bwhere\b[^\n]*\s\/r\b|\bfindstr\b[^\n]*\s\/s\b|\btree\b[^\n]*\s\/f\b|\brobocopy\b[^\n]*\s\/(?:s|e)\b/i;

/** Цель — корень диска: C:\ / E:/ (в кавычках или как отдельный токен). */
const DRIVE_ROOT_RE = /(?:^|[\s"'=,(])[A-Za-z]:[\\/](?=$|[\s"',;)&|*])/;

/**
 * Домашняя переменная/тильда как КОРЕНЬ цели, а не явный узкий подкаталог:
 * `$env:APPDATA -Recurse` и `$env:APPDATA\*` — корень, а
 * `$env:APPDATA\Microsoft\...\Start Menu` — конкретная папка (ses_myeteja8).
 */
const HOME_VAR = String.raw`(?:%USERPROFILE%|%APPDATA%|%PROGRAMDATA%|%LOCALAPPDATA%|\$env:(?:USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA)|\$HOME)`;
const HOME_ROOT_TAIL = String.raw`[\\/]?(?=$|[\s"',;)&|*])`;
const HOME_TARGET_RE = new RegExp(
  String.raw`${HOME_VAR}${HOME_ROOT_TAIL}|(?:^|[\s"'=,(])~${HOME_ROOT_TAIL}`,
  "i",
);

/** Простая команда-поиск/листинг без явного узкого подкаталога. */
const DOT_TARGET_RE = /(?:^|[\s"'=,(])(?:\.|\..)(?=$|[\s"',;)&|\\/])/;

function isContainerDir(dir: string): boolean {
  const resolved = resolve(dir);
  const root = parse(resolved).root;
  if (resolved.toLowerCase() === resolve(root).toLowerCase()) return true;
  return resolved.toLowerCase() === resolve(homedir()).toLowerCase();
}

/**
 * Возвращает true, если команда — широкий рекурсивный скан, который надо
 * отклонить с подсказкой. `workdir`/`baseDir` — уже абсолютные пути.
 */
export function isWideFilesystemScan(command: string, workdir: string, baseDir: string): boolean {
  if (!command || !RECURSIVE_RE.test(command)) return false;
  if (DRIVE_ROOT_RE.test(command) || HOME_TARGET_RE.test(command)) return true;
  const container = isContainerDir(workdir) || isContainerDir(baseDir);
  if (!container) return false;
  // Из home/корня диска рекурсивный листинг `.`/`..` или голая команда без пути.
  return DOT_TARGET_RE.test(command) || !/[A-Za-z0-9_.-]+\.[A-Za-z0-9]+|[\\/][A-Za-z0-9_.-]+/.test(command);
}

/** Блокирующий результат для bash-хендлера или undefined, если скан узкий. */
export function wideFilesystemScanBlock(
  ctx: ToolContext,
  command: string,
  workdir: string,
): ToolResult | undefined {
  if (!isWideFilesystemScan(command, workdir, ctx.baseDir)) return undefined;
  return {
    success: false,
    output: t("bash.wide_scan_hint"),
    errorMeta: { code: WIDE_SCAN_BLOCKED_CODE },
  };
}
