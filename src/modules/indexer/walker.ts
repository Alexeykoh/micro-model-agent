// Обход дерева проекта: индекс файлов с символами, вотчер, сигнатура дерева.
import {
  readdirSync,
  readFileSync,
  statSync,
  lstatSync,
  watch,
  type FSWatcher,
} from "fs";
import { readFile } from "fs/promises";
import { createHash } from "node:crypto";
import { join } from "path";
import type { Logger } from "../../logger/app-logger";
import { extractSymbolsDetailed, extractImports } from "./symbols";
import { loadIgnoreMatcher, type IgnoreMatcher } from "./gitignore";
import { t } from "../../i18n/index";
import { isIgnoredDirName, isIgnoredPath } from "./ignore";
import { DEFAULT_MAX_SCAN_ENTRIES, scanSourceFiles, type ScanOutcome } from "./scan";

export { isIgnoredDirName, isIgnoredFileName } from "./ignore";
export { DEFAULT_MAX_SCAN_ENTRIES } from "./scan";

/** Дефолтный кап файлов, если вызывающий не задал (см. `config.indexer.maxFiles`). */
export const DEFAULT_MAX_FILES = 1000;

/** Потолок размера одного файла (2 MiB): бандлы/генераты не читаем. */
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;

export type { IndexedFile, IndexResult, IndexerOptions } from "./walker-types";
import type { IndexedFile, IndexResult, IndexerOptions } from "./walker-types";
import type { SourceVisitor, UnreadableVisitor } from "./scan";

function readIgnoreFile(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/** Индексер: обход исходников, вотчер, сигнатура дерева, сводка. */
export class Indexer {
  private baseDir: string;
  private maxFiles: number;
  private maxFileBytes: number;
  private maxScanEntries: number;
  private ignores: IgnoreMatcher;
  private watcher: FSWatcher | FSWatcher[] | null = null;
  private logger?: Logger;
  private truncatedWarned = false;

  constructor(baseDir: string, opts: IndexerOptions = {}) {
    this.baseDir = baseDir;
    this.maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxScanEntries = opts.maxScanEntries ?? DEFAULT_MAX_SCAN_ENTRIES;
    this.logger = opts.logger;
    this.ignores =
      opts.respectGitignore === false
        ? { ignores: () => false }
        : loadIgnoreMatcher(baseDir, readIgnoreFile);
  }

  /** Подписка на изменения дерева (игнорируемые пути не пробрасываются). */
  watch(callback: (event: string, filename: string | null) => void): void {
    const handler = (event: string, filename: string | null): void => {
      if (filename && !isIgnoredPath(filename)) {
        callback(event, filename);
      }
    };
    try {
      // Рекурсивный вотч работает на macOS/Windows; на Linux опция игнорируется
      // или бросает в зависимости от сборки Node — ниже фолбэк.
      this.watcher = watch(this.baseDir, { recursive: true }, handler);
    } catch {
      this.watcher = this.watchNonRecursive(handler);
    }
  }

  /**
   * Linux-фолбэк: `fs.watch(recursive)` только для macOS/Windows, поэтому
   * смотрим каждый неигнорируемый подкаталог отдельно (нерекурсивно).
   * Best-effort: подкаталоги, созданные после `watch()`, требуют ручного refresh.
   */
  private watchNonRecursive(
    callback: (event: string, filename: string | null) => void,
  ): FSWatcher[] {
    const watchers: FSWatcher[] = [];
    const collectDirs = (dir: string, out: string[]): void => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      out.push(dir);
      for (const entry of entries) {
        const fullPath = join(dir, entry);
        try {
          const lst = lstatSync(fullPath, { throwIfNoEntry: false });
          if (!lst || lst.isSymbolicLink()) continue;
          if (statSync(fullPath).isDirectory() && !isIgnoredDirName(entry)) {
            collectDirs(fullPath, out);
          }
        } catch {
          // Нечитаемая запись — пропускаем, идём по остальным.
        }
      }
    };
    const dirs: string[] = [];
    collectDirs(this.baseDir, dirs);
    for (const dir of dirs) {
      try {
        watchers.push(watch(dir, callback));
      } catch (e) {
        this.logger?.warn(`watch failed for ${dir}: ${(e as Error).message}`);
      }
    }
    if (watchers.length === 0) {
      this.logger?.warn("file watcher unavailable: no directories could be watched");
    }
    return watchers;
  }

  /** Отписывается от вотчера. */
  unwatch(): void {
    if (this.watcher) {
      const all = Array.isArray(this.watcher) ? this.watcher : [this.watcher];
      for (const w of all) {
        try {
          w.close();
        } catch {
          // Уже закрыт — нечего делать.
        }
      }
      this.watcher = null;
    }
  }

  /**
   * Обходит каждый индексируемый исходник под `baseDir` и зовёт `visit` с
   * полным путём, относительным путём, id языка и stat. Уважает `maxFiles`,
   * `maxScanEntries`, `IGNORE_DIRS` и `.gitignore`/`.mmaignore`; содержимое НЕ
   * читает — `walk()` читает его для извлечения символов, а `scanSignature()`
   * пользуется только stat. Общий, чтобы оба прохода видели одно множество файлов.
   */
  private async eachSourceFile(
    visit: SourceVisitor,
    onUnreadable?: UnreadableVisitor,
  ): Promise<ScanOutcome> {
    const outcome = await scanSourceFiles(
      this.baseDir,
      this.ignores,
      { maxFiles: this.maxFiles, maxScanEntries: this.maxScanEntries },
      visit,
      onUnreadable,
    );
    if (outcome.truncated && !this.truncatedWarned) {
      this.truncatedWarned = true;
      this.logger?.warn(t("env.index_scan_truncated", { entries: String(outcome.entries) }));
    }
    return outcome;
  }

  /**
   * Полный обход: читает файлы, извлекает символы. Нечитаемые пропускает.
   *
   * Если передан предыдущий индекс, файлы с совпадающими `size` и `mtimeMs`
   * переиспользуются без чтения и повторного regex-разбора — тёплый пересбор
   * после правки одного файла стоит один обход `stat` + чтение изменённых.
   */
  async walk(prev?: IndexResult | null): Promise<IndexResult> {
    const files: IndexedFile[] = [];
    let totalSize = 0;
    let skipped = 0;
    const large = { count: 0, sample: "" };
    const unreadable = { count: 0, sample: "", error: "" };

    const prevByPath = new Map<string, IndexedFile>();
    if (prev) {
      for (const f of prev.files) prevByPath.set(f.path.replace(/\\/g, "/"), f);
    }

    const recordUnreadable = (relPath: string, error: unknown): void => {
      unreadable.count++;
      if (!unreadable.sample) {
        unreadable.sample = relPath;
        unreadable.error = String(error);
      }
    };

    const outcome = await this.eachSourceFile(
      async (fullPath, relPath, language, stat) => {
        if (stat.size > this.maxFileBytes) {
          skipped += 1;
          large.count++;
          if (!large.sample) large.sample = relPath;
          return;
        }
        const key = relPath.replace(/\\/g, "/");
        const cached = prevByPath.get(key);
        if (
          cached &&
          cached.size === stat.size &&
          typeof cached.mtimeMs === "number" &&
          cached.mtimeMs === stat.mtimeMs
        ) {
          files.push({ ...cached, path: relPath });
          totalSize += stat.size;
          return;
        }
        try {
          const content = await readFile(fullPath, "utf-8");
          const symbols = extractSymbolsDetailed(content, language);
          files.push({
            path: relPath,
            language,
            symbols,
            imports: extractImports(content),
            exports: symbols.map((s) => s.name),
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
          totalSize += stat.size;
        } catch (e) {
          // Чтение упало после успешного stat — пропускаем файл, берём остальные.
          recordUnreadable(relPath, e);
        }
      },
      recordUnreadable,
    );

    if (large.count > 0 || unreadable.count > 0) {
      const sample = large.sample || unreadable.sample;
      this.logger?.warn(
        t("env.index_skip_summary", {
          large: String(large.count),
          unreadable: String(unreadable.count),
          sample,
        }),
        {
          large: large.count,
          unreadable: unreadable.count,
          sample,
          ...(unreadable.error ? { error: unreadable.error } : {}),
        },
      );
    }

    return { files, totalSize, skipped, truncated: outcome.truncated };
  }

  /**
   * Дешёвый бесконтентный отпечаток индексируемого дерева: отсортированные
   * `path\0size\0mtimeMs`, хешированные SHA-1. `IndexCache` хранит его и
   * пересчитывает на load, отбраковывая протухший `index-cache.json` (файл
   * добавлен/удалён/правлен после обхода — сигнатура меняется). Только stat,
   * без чтения файлов — но с теми же бюджетами обхода, что и `walk()`.
   */
  async scanSignature(): Promise<string> {
    const parts: string[] = [];
    await this.eachSourceFile((_fullPath, relPath, _language, stat) => {
      parts.push(`${relPath}\u0000${stat.size}\u0000${Math.floor(stat.mtimeMs)}`);
    });
    parts.sort();
    return createHash("sha1").update(parts.join("\n")).digest("hex");
  }

  /** Однострочная сводка индекса (файлы, размер, языки). */
  summarize(result: IndexResult): string {
    const byLang: Record<string, number> = {};
    for (const f of result.files) {
      byLang[f.language] = (byLang[f.language] || 0) + 1;
    }
    const langs = Object.entries(byLang)
      .sort((a, b) => b[1] - a[1])
      .map(([lang, count]) => `${lang}:${count}`)
      .join(", ");

    return `[Index: ${result.files.length} files, ${(result.totalSize / 1024).toFixed(1)}KB (${langs})]`;
  }
}
