// Кеш реестра сессий (INV-W3, спека 2026-11-04-webui-latency-design, C3).
//
// В `~/.mma/sessions` на порядок больше каталогов, чем сессий: без кеша каждый
// `listSessions` статит их все синхронно в event loop (~150 мс на 3 874
// каталога). Два кеша живут вместе и на одном TTL: список сессий и
// отсутствующие меты — оба отвечают на вопрос «что в каталоге».
import type { SessionMeta } from "./types";

/** TTL обоих кешей реестра. */
export const SESSIONS_LIST_TTL_MS = 1_000;

/** Потолок кеша отсутствующих мет: id приходят от клиента, карта не растёт вечно. */
export const MISSING_CACHE_MAX = 512;

/** TTL-кеш списка сессий плюс кеш отсутствующих мет. */
export class SessionListCache {
  private items: SessionMeta[] | null = null;
  private at = Number.NEGATIVE_INFINITY;
  private missing = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly missingMax: number;

  constructor(ttlMs: number = SESSIONS_LIST_TTL_MS, missingMax: number = MISSING_CACHE_MAX) {
    this.ttlMs = ttlMs;
    this.missingMax = missingMax;
  }

  /** Закешированный список; `null` — окно истекло, пора пересканировать. */
  peek(now: number): SessionMeta[] | null {
    if (this.items === null || now - this.at >= this.ttlMs) return null;
    return this.items;
  }

  /** Запомнить свежий список (копию держит владелец). */
  remember(items: SessionMeta[], now: number): void {
    this.items = items;
    this.at = now;
  }

  /** Известно ли в пределах окна, что меты нет. */
  missingSince(id: string, now: number): boolean {
    const at = this.missing.get(id);
    return at !== undefined && now - at < this.ttlMs;
  }

  /** Мета отсутствует или битая — проверено в момент `now`. */
  markMissing(id: string, now: number): void {
    this.missing.set(id, now);
    this.pruneMissing(now);
    while (this.missing.size > this.missingMax) {
      const oldest = this.missing.keys().next().value;
      if (oldest === undefined) break;
      this.missing.delete(oldest);
    }
  }

  /** Вычищает протухшие отрицательные ответы. */
  private pruneMissing(now: number): void {
    for (const [id, at] of this.missing) {
      if (now - at >= this.ttlMs) this.missing.delete(id);
    }
  }

  /** Мета записана через стор — отрицательный ответ устарел. */
  forget(id: string): void {
    this.missing.delete(id);
  }

  /** Сброс списка: запись или удаление меты. */
  invalidate(): void {
    this.items = null;
  }
}

/** Сканирование каталога сессий в список мет (сортировка по updatedAt). */
export function scanSessionList(
  loadMeta: (id: string) => SessionMeta | null,
  names: string[],
): SessionMeta[] {
  const sessions: SessionMeta[] = [];
  for (const name of names) {
    const meta = loadMeta(name);
    if (meta) sessions.push(meta);
  }
  sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  return sessions;
}
