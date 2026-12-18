// Дисковый кэш индекса проекта: envelope с версией, root и сигнатурой дерева.
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "fs";
import { join } from "path";
import type { IndexResult, IndexedFile } from "./walker";
import type { Logger } from "../../logger/app-logger";
import { causeOf } from "../../logger/diagnose";

/**
 * Инкремент при смене envelope или формы `IndexResult`: кэши старого MMA
 * считаются протухшими и перестраиваются.
 */
/** Версия схемы кэша индекса. */
export const CACHE_VERSION = 3;

/**
 * Проверяет форму значения как `IndexedFile` перед доверием дисковому кэшу.
 * `symbols`/`mtimeMs` опциональны для чтения: запись всегда их ставит, но
 * форма не должна рушиться на кэше, где их ещё нет (инкрементальный reuse
 * просто отключится и файл перечитается).
 */
function isIndexedFile(v: unknown): v is IndexedFile {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Record<string, unknown>;
  return (
    typeof f.path === "string" &&
    typeof f.language === "string" &&
    Array.isArray(f.exports) &&
    typeof f.size === "number"
  );
}

/** True, если значение — целый `IndexResult` пригодной для использования формы. */
function isIndexResult(v: unknown): v is IndexResult {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    Array.isArray(r.files) &&
    (r.files as unknown[]).every(isIndexedFile) &&
    typeof r.totalSize === "number"
  );
}

/** Дисковая обёртка с валидационными метаданными вокруг индекса. */
interface CacheEnvelope {
  version: number;
  /** Абсолютный корень проекта, для которого построен индекс. */
  root: string;
  /** Отпечаток дерева из `Indexer.scanSignature()` на момент сохранения. */
  signature: string;
  /** Время сборки индекса (epoch ms). */
  builtAt?: number;
  result: IndexResult;
}

/** Опции кэша индекса: корень проекта и функция сигнатуры дерева. */
export interface IndexCacheOptions {
  /** Абсолютный корень проекта; кэш под другой root отвергается. */
  root?: string;
  /**
   * Текущая сигнатура дерева проекта (sync или async). Если задана, `load()`
   * пересчитывает её и отвергает кэш с другой сохранённой сигнатурой — протухшая
   * карта проекта никогда не попадёт в системный промпт. Опусти для отключения.
   */
  signature?: () => string | Promise<string>;
  /** Куда сообщить о битом кэше: «нет файла» и «файл не разобрался» — разное. */
  logger?: Pick<Logger, "warn" | "debug">;
}

/** Разобранный envelope до валидации сигнатуры. */
interface ParsedCache {
  result: IndexResult;
  builtAt: number | null;
  signature: string;
}

/** Результат чтения кэша: «нет файла», «битый файл» и «протух» — разные. */
export type IndexCacheRead =
  | { status: "ok"; result: IndexResult }
  | { status: "absent" }
  | { status: "stale"; cause: string }
  | { status: "corrupt"; cause: string };

type EnvelopeRead =
  | { status: "ok"; parsed: ParsedCache }
  | { status: "absent" }
  | { status: "corrupt"; cause: string };

/** Дисковый кэш индекса с валидацией версии/root/сигнатуры. */
export class IndexCache {
  private cachePath: string;
  private cache: IndexResult | null = null;
  private cachedBuiltAt: number | null = null;
  private root: string | undefined;
  private signature: (() => string | Promise<string>) | undefined;
  private logger: Pick<Logger, "warn" | "debug"> | undefined;

  constructor(cacheDir: string, opts: IndexCacheOptions = {}) {
    this.cachePath = join(cacheDir, "index-cache.json");
    this.root = opts.root;
    this.signature = opts.signature;
    this.logger = opts.logger;
  }

  /**
   * Разбирает `index-cache.json` и проверяет версию схемы, `root` и форму
   * результата — общее для строгой загрузки и загрузки для reuse.
   */
  private readEnvelope(): EnvelopeRead {
    if (!existsSync(this.cachePath)) return { status: "absent" };
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, "utf-8")) as Partial<CacheEnvelope>;
      if (parsed.version !== CACHE_VERSION) {
        return { status: "corrupt", cause: `schema version ${String(parsed.version)} != ${CACHE_VERSION}` };
      }
      if (!isIndexResult(parsed.result)) return { status: "corrupt", cause: "invalid result shape" };
      if (this.root !== undefined && parsed.root !== this.root) {
        return { status: "corrupt", cause: "cache root mismatch" };
      }
      return {
        status: "ok",
        parsed: {
          result: parsed.result,
          builtAt: typeof parsed.builtAt === "number" ? parsed.builtAt : null,
          signature: typeof parsed.signature === "string" ? parsed.signature : "",
        },
      };
    } catch (err: unknown) {
      return { status: "corrupt", cause: causeOf(err) };
    }
  }

  /**
   * Читает кэш с честным статусом: `absent` (файла нет), `corrupt` (не
   * разобрался/чужая схема/root), `stale` (сигнатура дерева разошлась) или `ok`.
   * Битый кэш пишется в лог — иначе он неотличим от «кэша ещё не было».
   */
  async loadWithStatus(): Promise<IndexCacheRead> {
    if (this.cache) return { status: "ok", result: this.cache };
    const read = this.readEnvelope();
    if (read.status === "corrupt") {
      this.logger?.warn("index cache read failed — rebuilding", {
        operation: "indexer.cache.read",
        cause: read.cause,
      });
      return { status: "corrupt", cause: read.cause };
    }
    if (read.status === "absent") return { status: "absent" };
    if (this.signature && (await this.currentSignature()) !== read.parsed.signature) {
      const cause = "cached tree signature does not match current tree";
      this.logger?.debug("index cache is stale — rebuilding", {
        operation: "indexer.cache.read",
        cause,
      });
      return { status: "stale", cause };
    }
    this.cache = read.parsed.result;
    this.cachedBuiltAt = read.parsed.builtAt;
    return { status: "ok", result: this.cache };
  }

  /**
   * Возвращает кэшированный индекс, только если он описывает текущее дерево
   * И имеет пригодную форму. Вызывающие на `null` делают полный обход.
   */
  async load(): Promise<IndexResult | null> {
    const read = await this.loadWithStatus();
    return read.status === "ok" ? read.result : null;
  }

  /**
   * Возвращает кэш для инкрементального переиспользования: проверяются только
   * версия/root/форма, сигнатура игнорируется. `walk(prev)` сам решит по
   * per-file `size`/`mtimeMs`, какие файлы перечитать. Не заполняет `this.cache`
   * (строгая `load()` должна остаться честной).
   */
  async loadForReuse(): Promise<IndexResult | null> {
    const read = this.readEnvelope();
    return read.status === "ok" ? read.parsed.result : null;
  }

  /** Сохраняет результат индекса в кэш (память + диск). */
  async save(result: IndexResult): Promise<void> {
    const now = Date.now();
    this.cache = result;
    this.cachedBuiltAt = now;
    const envelope: CacheEnvelope = {
      version: CACHE_VERSION,
      root: this.root ?? "",
      signature: await this.currentSignature(),
      builtAt: now,
      result,
    };
    const dir = join(this.cachePath, "..");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(this.cachePath, JSON.stringify(envelope), "utf-8");
  }

  /** Инвалидирует кэш (память + дисковый файл). */
  invalidate(): void {
    this.cache = null;
    this.cachedBuiltAt = null;
    if (existsSync(this.cachePath)) {
      try {
        rmSync(this.cachePath);
      } catch {
        /* best-effort очистка */
      }
    }
  }

  /** Время сборки кэшированного индекса (epoch ms) или null. */
  getBuiltAt(): number | null {
    return this.cachedBuiltAt;
  }

  /**
   * Считает сигнатуру дерева защищённо: нечитаемое дерево даёт пустую строку,
   * которая не совпадёт с сохранённой успешным обходом — битое дерево
   * инвалидирует кэш, а не вызывает доверие к нему.
   */
  private async currentSignature(): Promise<string> {
    if (!this.signature) return "";
    try {
      return await this.signature();
    } catch {
      return "";
    }
  }
}
