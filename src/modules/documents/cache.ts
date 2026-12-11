/**
 * Дисковый кэш корпуса документов (INV-D4/D5). По образцу
 * `src/modules/indexer/cache.ts`, но **изолирован** от индексатора кода: свой
 * файл (`documents-cache.json`), свой envelope и своя валидация. Чужой/битый/
 * старого формата кэш **игнорируется**, а не доверяется.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocChunk } from "./chunks";
import type { Logger } from "../../logger/app-logger";
import { causeOf } from "../../logger/diagnose";

/** Версия схемы кэша: инкремент делает старые кэши протухшими. */
export const CACHE_VERSION = 3;

/** Имя файла кэша корпуса рядом с `index-cache.json`. */
export const CACHE_FILE = "documents-cache.json";

/** Запись корпуса: файл + метаданные + оглавление + чанки. */
export interface DocEntry {
  /** Абсолютный путь (для чтения/enforcement, не для сообщений модели). */
  path: string;
  /** Путь относительно `baseDir` (forward-slash) — для модели и `document_read`. */
  rel: string;
  mtimeMs: number;
  size: number;
  outline: string[];
  chunks: DocChunk[];
  /** Причина деградации разбора (например, «почти скан»), если была (INV-D5). */
  degraded?: string;
}

/** Дисковая обёртка с метаданными валидации вокруг записей корпуса. */
interface CacheEnvelope {
  version: number;
  /** Абсолютный корень проиндексированного каталога. */
  root: string;
  signature: string;
  builtAt?: number;
  entries: DocEntry[];
}

/** Опции кэша корпуса. */
export interface DocumentsCacheOptions {
  /** Абсолютный корень; кэш под другой root отвергается. */
  root?: string;
  /** Текущая сигнатура дерева; при расхождении кэш отвергается. */
  signature?: () => string;
  /** Куда сообщить о битом кэше: «нет файла» и «файл не разобрался» — разное. */
  logger?: Pick<Logger, "warn" | "debug">;
}

/** Результат чтения кэша корпуса: отсутствие и повреждение различимы. */
export type DocumentsCacheRead =
  | { status: "ok"; entries: DocEntry[] }
  | { status: "absent" }
  | { status: "stale"; cause: string }
  | { status: "corrupt"; cause: string };

/** Проверяет форму одного чанка. */
function isChunk(v: unknown): v is DocChunk {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c.id === "string" && typeof c.text === "string" && (c.section === undefined || typeof c.section === "string") &&
    (c.page === undefined || typeof c.page === "number");
}

/** Проверяет форму одной записи корпуса. */
function isEntry(v: unknown): v is DocEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.path === "string" &&
    typeof e.rel === "string" &&
    typeof e.mtimeMs === "number" &&
    typeof e.size === "number" &&
    Array.isArray(e.outline) &&
    e.outline.every((t) => typeof t === "string") &&
    Array.isArray(e.chunks) &&
    e.chunks.every(isChunk) &&
    (e.degraded === undefined || typeof e.degraded === "string")
  );
}

/** Дисковый кэш корпуса с валидацией версии/root/сигнатуры/формы. */
export class DocumentsCache {
  private readonly cachePath: string;
  private cache: DocEntry[] | null = null;
  private readonly root: string | undefined;
  private readonly signature: (() => string) | undefined;
  private readonly logger: Pick<Logger, "warn" | "debug"> | undefined;

  constructor(cacheDir: string, opts: DocumentsCacheOptions = {}) {
    this.cachePath = join(cacheDir, CACHE_FILE);
    this.root = opts.root;
    this.signature = opts.signature;
    this.logger = opts.logger;
  }

  /**
   * Разбирает envelope и проверяет версию/root/форму. Чужой формат, битый JSON
   * или частично записанный файл — `corrupt` (кэш отвергается, не доверяется);
   * отсутствующий файл — `absent`.
   */
  private readEnvelope(): DocumentsCacheRead {
    if (!existsSync(this.cachePath)) return { status: "absent" };
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, "utf-8")) as Partial<CacheEnvelope>;
      if (parsed.version !== CACHE_VERSION) {
        return { status: "corrupt", cause: `schema version ${String(parsed.version)} != ${CACHE_VERSION}` };
      }
      if (!Array.isArray(parsed.entries)) return { status: "corrupt", cause: "entries is not an array" };
      if (!parsed.entries.every(isEntry)) return { status: "corrupt", cause: "invalid entry shape" };
      if (this.root !== undefined && parsed.root !== this.root) {
        return { status: "corrupt", cause: "cache root mismatch" };
      }
      if (this.signature && this.currentSignature() !== (parsed.signature ?? "")) {
        return { status: "stale", cause: "cached corpus signature does not match current tree" };
      }
      return { status: "ok", entries: parsed.entries };
    } catch (err: unknown) {
      return { status: "corrupt", cause: causeOf(err) };
    }
  }

  /**
   * Читает кэш с честным статусом; битый файл логируется, а не выглядит как
   * «кэша ещё не было».
   */
  loadWithStatus(): DocumentsCacheRead {
    if (this.cache) return { status: "ok", entries: this.cache };
    const read = this.readEnvelope();
    if (read.status === "corrupt") {
      this.logger?.warn("documents cache read failed — rebuilding", {
        operation: "documents.cache.read",
        cause: read.cause,
      });
      return read;
    }
    if (read.status === "stale") {
      this.logger?.debug("documents cache is stale — rebuilding", {
        operation: "documents.cache.read",
        cause: read.cause,
      });
      return read;
    }
    if (read.status === "ok") this.cache = read.entries;
    return read;
  }

  /** Загружает записи, только если кэш валиден; иначе `null` (полная пересборка). */
  load(): DocEntry[] | null {
    const read = this.loadWithStatus();
    return read.status === "ok" ? read.entries : null;
  }

  /** Сохраняет записи в кэш (память + диск); `signature` — отпечаток инвентаря. */
  save(entries: DocEntry[], signature?: string): void {
    this.cache = entries;
    const envelope: CacheEnvelope = {
      version: CACHE_VERSION,
      root: this.root ?? "",
      signature: signature ?? this.currentSignature(),
      builtAt: Date.now(),
      entries,
    };
    if (!existsSync(join(this.cachePath, ".."))) mkdirSync(join(this.cachePath, ".."), { recursive: true });
    writeFileSync(this.cachePath, JSON.stringify(envelope), "utf-8");
  }

  /** Инвалидирует кэш (память + дисковый файл). */
  invalidate(): void {
    this.cache = null;
    if (existsSync(this.cachePath)) {
      try {
        rmSync(this.cachePath);
      } catch {
        /* best-effort очистка */
      }
    }
  }

  /** Сигнатура защищённо: нечитаемое дерево даёт строку, не совпадающую с сохранённой. */
  private currentSignature(): string {
    if (!this.signature) return "";
    try {
      return this.signature();
    } catch {
      return "";
    }
  }
}
