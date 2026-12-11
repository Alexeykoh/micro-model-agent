// Фильтр выдачи `grep` по scope/denied/protected. Выдача `rg`/`grep` — строки
// `path:line:text`; без `path` поиск идёт от baseDir и иначе отдаёт субагенту
// содержимое чужих файлов (аудит W2).
import { resolve } from "path";
import type { ToolContext } from "./types";
import { isPathInScope } from "../modules/security/path-validator";
import { matchesAnyGlob } from "../modules/security/path-glob";
import { matchProtectedPath } from "../modules/security/protected-paths";
import { t } from "../i18n/index";

/** Строка совпадения: путь до `:<line>:`. Нежадный префикс переживает `C:\`. */
const MATCH_RE = /^(.*?):(\d+):/;

/** Виден ли файл результата при текущем scope/denied/protected. */
export function isGrepPathVisible(ctx: ToolContext, filePath: string): boolean {
  const abs = resolve(ctx.baseDir, filePath);
  const pathsCfg = ctx.config?.security?.paths;
  const denied = pathsCfg?.denied ?? [];
  if (ctx.scope !== undefined && !isPathInScope(ctx.baseDir, abs, ctx.scope, pathsCfg).allowed) {
    return false;
  }
  if (denied.length > 0 && matchesAnyGlob(abs, ctx.baseDir, denied)) return false;
  if (matchProtectedPath(ctx.baseDir, abs) !== undefined) return false;
  return true;
}

/** Отбрасывает строки совпадений из невидимых путей; считает скрытые. */
export function filterGrepOutput(
  output: string,
  ctx: ToolContext,
): { output: string; hidden: number } {
  if (!output) return { output, hidden: 0 };
  const kept: string[] = [];
  let hidden = 0;
  for (const line of output.split("\n")) {
    const m = MATCH_RE.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    if (isGrepPathVisible(ctx, m[1]!)) kept.push(line);
    else hidden += 1;
  }
  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n");
  const note = hidden > 0 ? `\n${t("file.glob_hidden", { count: String(hidden) })}` : "";
  if (body.trim() === "" && hidden > 0) {
    return { output: t("file.no_matches") + note, hidden };
  }
  return { output: body + note, hidden };
}
