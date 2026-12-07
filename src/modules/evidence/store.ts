/**
 * Per-session хранилище индексов (INV-EH-1/2, INV-8).
 *
 * Хендл — адрес внутри сессии, не файл и не авторизация: `resolve` из другой
 * сессии возвращает `null`. Кап 200 записей и TTL с ленивым GC — без таймеров.
 */
import { createHash } from "node:crypto";
import type { EvidenceIndex } from "../../core/api/evidence";

export interface EvidenceStoreOptions {
  /** Время жизни записи; 0 — немедленное истечение (для тестов GC). */
  ttlMs?: number;
  /** Общий кап записей во всех сессиях. */
  maxEntries?: number;
}

interface Entry {
  index: EvidenceIndex;
  expiresAt: number;
  touched: number;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 200;

/**
 * `ev:web:<hash>` из непрозрачной hex-строки. Из входного хеша остаются только
 * `[0-9a-f]`; короткий/мусорный хеш заменяется sha256, чтобы в адрес никогда
 * не попали `/`, `..` или расширение файла.
 */
export function makeHandle(hash: string): string {
  const hex = hash.replace(/[^0-9a-f]/gi, "").toLowerCase();
  const safe =
    hex.length >= 8 ? hex.slice(0, 32) : createHash("sha256").update(hash).digest("hex").slice(0, 32);
  return `ev:web:${safe}`;
}

export class EvidenceStore {
  private readonly sessions = new Map<string, Map<string, Entry>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private clock = 0;

  constructor(options: EvidenceStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  ingest(index: EvidenceIndex, sessionId: string): EvidenceIndex {
    this.gc();
    let bucket = this.sessions.get(sessionId);
    if (!bucket) {
      bucket = new Map();
      this.sessions.set(sessionId, bucket);
    }
    bucket.set(index.handle, {
      index,
      expiresAt: Date.now() + this.ttlMs,
      touched: ++this.clock,
    });
    this.evict();
    return index;
  }

  resolve(handle: string, sessionId: string): EvidenceIndex | null {
    this.gc();
    const entry = this.sessions.get(sessionId)?.get(handle);
    if (!entry) return null;
    entry.touched = ++this.clock;
    return entry.index;
  }

  /** Число живых записей во всех сессиях (после GC). */
  size(): number {
    this.gc();
    let total = 0;
    for (const bucket of this.sessions.values()) total += bucket.size;
    return total;
  }

  /** Полная очистка — вызывается в `teardown` модуля (INV-7). */
  clear(): void {
    this.sessions.clear();
  }

  private gc(): void {
    const now = Date.now();
    for (const [sessionId, bucket] of this.sessions) {
      for (const [handle, entry] of bucket) {
        if (now >= entry.expiresAt) bucket.delete(handle);
      }
      if (bucket.size === 0) this.sessions.delete(sessionId);
    }
  }

  private evict(): void {
    while (this.size() > this.maxEntries) {
      let oldestSession = "";
      let oldestHandle = "";
      let oldest = Number.POSITIVE_INFINITY;
      for (const [sessionId, bucket] of this.sessions) {
        for (const [handle, entry] of bucket) {
          if (entry.touched < oldest) {
            oldest = entry.touched;
            oldestSession = sessionId;
            oldestHandle = handle;
          }
        }
      }
      if (!oldestSession) return;
      this.sessions.get(oldestSession)?.delete(oldestHandle);
    }
  }
}
