// Асинхронный обход дерева проекта с бюджетами: не блокирует event loop и не
// тонет в чужих каталогах (игры/LLM/диск целиком), когда workspace огромный.
import { readdir, lstat, stat } from "fs/promises";
import type { Stats } from "fs";
import { join, relative, extname } from "path";
import { languageIdForExt } from "./symbols";
import type { IgnoreMatcher } from "./gitignore";
import { isIgnoredDirName, isIgnoredFileName } from "./ignore";

/** Потолок просмотренных записей (файлы + каталоги, включая игнорируемые). */
export const DEFAULT_MAX_SCAN_ENTRIES = 20_000;

/** Как часто отдавать управление event loop при обходе. */
const YIELD_EVERY = 256;

/** Лимиты обхода: индексируемые файлы и общее число просмотренных записей. */
export interface ScanLimits {
  maxFiles: number;
  maxScanEntries: number;
}

/** Итог обхода: сколько записей просмотрено и упёрлись ли в бюджет. */
export interface ScanOutcome {
  entries: number;
  truncated: boolean;
}

/** Посетитель найденного исходника; может быть асинхронным (чтение файла). */
export type SourceVisitor = (
  fullPath: string,
  relPath: string,
  language: string,
  stat: Stats,
) => void | Promise<void>;

/** Посетитель нечитаемой записи (stat/readdir упал). */
export type UnreadableVisitor = (relPath: string, error: unknown) => void;

interface ScanContext {
  baseDir: string;
  ignores: IgnoreMatcher;
  limits: ScanLimits;
  visit: SourceVisitor;
  onUnreadable?: UnreadableVisitor;
  entries: number;
  files: number;
  truncated: boolean;
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Обходит индексируемые исходники под `baseDir`, отдавая управление event loop
 * каждые `YIELD_EVERY` записей. Уважает `maxFiles`, `maxScanEntries`, игнор-каталоги
 * и `.gitignore`/`.mmaignore`. Симлинки пропускаются (могут вести наружу/циклить).
 */
export async function scanSourceFiles(
  baseDir: string,
  ignores: IgnoreMatcher,
  limits: ScanLimits,
  visit: SourceVisitor,
  onUnreadable?: UnreadableVisitor,
): Promise<ScanOutcome> {
  const ctx: ScanContext = {
    baseDir,
    ignores,
    limits,
    visit,
    ...(onUnreadable ? { onUnreadable } : {}),
    entries: 0,
    files: 0,
    truncated: false,
  };
  await walkDir(baseDir, ctx);
  return { entries: ctx.entries, truncated: ctx.truncated };
}

async function walkDir(dir: string, ctx: ScanContext): Promise<void> {
  if (ctx.files >= ctx.limits.maxFiles || ctx.truncated) return;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (ctx.files >= ctx.limits.maxFiles) return;
    if (ctx.entries >= ctx.limits.maxScanEntries) {
      ctx.truncated = true;
      return;
    }
    ctx.entries++;
    const indexed = await visitEntry(dir, entry, ctx);
    if (indexed) ctx.files++;
    if (ctx.entries % YIELD_EVERY === 0) await yieldToLoop();
  }
}

async function visitEntry(dir: string, entry: string, ctx: ScanContext): Promise<boolean> {
  const fullPath = join(dir, entry);
  const relPath = relative(ctx.baseDir, fullPath);
  try {
    const lst = await lstat(fullPath, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink()) return false;
    const statInfo = await stat(fullPath);

    if (statInfo.isDirectory()) {
      if (!isIgnoredDirName(entry) && !ctx.ignores.ignores(relPath, true)) {
        await walkDir(fullPath, ctx);
      }
      return false;
    }
    if (!statInfo.isFile()) return false;
    if (isIgnoredFileName(entry) || ctx.ignores.ignores(relPath, false)) return false;
    const language = languageIdForExt(extname(entry).toLowerCase());
    if (!language) return false;
    await ctx.visit(fullPath, relPath, language, statInfo);
    return true;
  } catch (e) {
    ctx.onUnreadable?.(relPath, e);
    return false;
  }
}
