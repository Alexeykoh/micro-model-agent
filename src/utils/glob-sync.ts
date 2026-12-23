/**
 * Переносимый glob-поиск без `fs.globSync` (есть только в Node 22+ / Bun 1.2+).
 * Нужен для legacy-сборки под macOS Catalina (Bun 1.0.x), а также безопасен на
 * текущих рантаймах. Поддерживает `*`, `?`, `**`, относительные и абсолютные
 * шаблоны; результат — пути, отсортированные лексикографически.
 */
import { readdirSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/** Glob → регулярное выражение (достаточно для шаблонов инструмента glob). */
function globPatternToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  const fold = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  let body = fold.endsWith("/") ? fold.slice(0, -1) : fold;
  const tailRecursive = body.endsWith("/**");
  if (tailRecursive) body = body.slice(0, -"/**".length);

  let re = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "*" && body[i + 1] === "*") {
      i++;
      if (body[i + 1] === "/") {
        i++;
        re += "(?:[^/]+/)*";
      } else {
        re += ".*";
      }
      continue;
    }
    if (ch === "*") {
      re += "[^/]*";
      continue;
    }
    if (ch === "?") {
      re += "[^/]";
      continue;
    }
    re += escapeRegexChar(ch);
  }
  if (tailRecursive) re += "(?:/.*)?";
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

function walk(dir: string, out: string[]): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    out.push(full);
    if (entry.isDirectory()) walk(full, out);
  }
}

export interface GlobSyncOptions {
  cwd?: string;
}

/**
 * Синхронный поиск файлов/каталогов по glob-шаблону. Относительный шаблон
 * возвращает пути через `/` относительно `cwd`, абсолютный — абсолютные пути.
 */
export function globSync(pattern: string, opts: GlobSyncOptions = {}): string[] {
  const raw = pattern.replace(/\\/g, "/");
  if (!raw) return [];
  const absolute = isAbsolute(raw);
  const cwd = resolve(opts.cwd ?? process.cwd());

  if (!/[*?]/.test(raw)) {
    const target = absolute ? raw : join(cwd, raw);
    try {
      statSync(target);
      return [absolute ? target : raw];
    } catch {
      return [];
    }
  }

  // База обхода — статический префикс до первого wildcard.
  const firstWild = raw.search(/[*?]/);
  const staticPart = raw.slice(0, firstWild);
  const lastSlash = staticPart.lastIndexOf("/");
  const basePattern = lastSlash >= 0 ? staticPart.slice(0, lastSlash) : "";
  const relPattern = lastSlash >= 0 ? raw.slice(lastSlash + 1) : raw;

  let baseDir: string;
  if (absolute) {
    baseDir = basePattern || "/";
  } else {
    baseDir = resolve(cwd, basePattern || ".");
  }
  const matcher = globPatternToRegExp(relPattern);
  const all: string[] = [];
  walk(baseDir, all);

  const matched: string[] = [];
  for (const full of all) {
    const rel = relative(baseDir, full).split(sep).join("/");
    if (!matcher.test(rel)) continue;
    matched.push(absolute ? full : rel);
  }
  matched.sort();
  return matched;
}
