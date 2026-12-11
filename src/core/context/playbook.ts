/**
 * Playbook эксперимента «агентское редактирование контекста» (ACE-механика):
 * атомарные bullet'ы-уроки с id и счётчиками helpful/harmful. Хранится рядом с
 * леджером (`.mma/playbook.json`), инжектится в системный промпт блоком
 * `## Playbook`.
 *
 * Инкрементальные дельты, а не переписывание: ACE (ICLR 2026) показал, что
 * полное переписывание контекста схлопывает его, а дописывание пунктов — нет.
 * Дедуп — по нормализованному тексту (без эмбеддингов и новых зависимостей).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PromptBlock } from "../types";
import { estimateTokens } from "../../llm/token-counter";

/** Потолки playbook. Константы, не конфиг: эксперимент не должен разрастаться. */
export const PLAYBOOK_MAX_ITEMS = 200;
export const PLAYBOOK_MAX_CHARS = 12_000;
export const PLAYBOOK_INJECT_CHARS = 6_000;
export const PLAYBOOK_ITEM_MAX_CHARS = 240;

/** Секции bullet'а — короткий закрытый список, чтобы не плодить мусор. */
export const PLAYBOOK_SECTIONS = ["build", "test", "api", "cli", "web", "docs", "other"] as const;
export type PlaybookSection = (typeof PLAYBOOK_SECTIONS)[number];

/** Один bullet-урок. */
export interface PlaybookItem {
  id: string;
  section: PlaybookSection;
  text: string;
  helpful: number;
  harmful: number;
  evidence?: string;
  createdAt: string;
  updatedAt: string;
}

interface PlaybookFile {
  version: 1;
  nextId: number;
  items: PlaybookItem[];
}

export function isPlaybookSection(value: string): value is PlaybookSection {
  return (PLAYBOOK_SECTIONS as readonly string[]).includes(value);
}

/** Нормализация для дедупа: trim + collapse + lowercase. */
export function normalizePlaybookText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Разрез текста bullet'а по лимиту (хвост помечается). */
function clampItem(text: string): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= PLAYBOOK_ITEM_MAX_CHARS) return clean;
  return `${clean.slice(0, PLAYBOOK_ITEM_MAX_CHARS - 14)}…[truncated]`;
}

/**
 * Хранилище playbook. `load()` ленивый и fail-open: битый файл читается как
 * пустой, причина уходит в `onDiagnostic` (INV-15), ход не падает.
 */
export class Playbook {
  private items: PlaybookItem[] = [];
  private nextId = 1;
  private loaded = false;

  constructor(
    readonly filePath: string,
    private onDiagnostic?: (cause: string) => void,
  ) {}

  /**
   * Обновляет приёмник диагностики у уже созданного синглтона. Первый вызов
   * `getPlaybook` мог прийти из тула без логгера; последующий bootstrap-вызов
   * несёт `onDiagnostic`, и без этого сеттера синглтон навсегда терял канал
   * (INV-15: fail-open обязан оставить сигнал).
   */
  setDiagnostic(onDiagnostic?: (cause: string) => void): void {
    this.onDiagnostic = onDiagnostic;
  }

  private diagnostic(cause: string): void {
    try {
      this.onDiagnostic?.(cause);
    } catch {
      // диагностика не должна ронять инструмент
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.filePath)) return;
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<PlaybookFile>;
      if (!Array.isArray(parsed.items)) {
        this.diagnostic("playbook: bad file shape, starting empty");
        return;
      }
      this.items = parsed.items
        .filter(
          (it): it is PlaybookItem =>
            Boolean(it) &&
            typeof it.id === "string" &&
            typeof it.text === "string" &&
            isPlaybookSection(String(it.section)),
        )
        .slice(0, PLAYBOOK_MAX_ITEMS)
        .map((it) => ({
          ...it,
          helpful: Number.isFinite(it.helpful) ? it.helpful : 0,
          harmful: Number.isFinite(it.harmful) ? it.harmful : 0,
        }));
      this.nextId = Number.isFinite(parsed.nextId) ? Number(parsed.nextId) : this.items.length + 1;
    } catch {
      this.diagnostic("playbook: unreadable file, starting empty");
    }
  }

  /** Список: сначала полезные, затем свежие. */
  list(): PlaybookItem[] {
    this.ensureLoaded();
    return [...this.items].sort(
      (a, b) => b.helpful - b.harmful - (a.helpful - a.harmful) || b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  size(): number {
    this.ensureLoaded();
    return this.items.length;
  }

  /** Добавляет bullet; дубль по тексту инкрементит helpful вместо новой записи. */
  add(
    section: PlaybookSection,
    text: string,
    evidence?: string,
  ): { item: PlaybookItem; deduped: boolean } {
    this.ensureLoaded();
    const clean = clampItem(text);
    const key = normalizePlaybookText(clean);
    const existing = this.items.find((it) => normalizePlaybookText(it.text) === key);
    const now = new Date().toISOString();
    if (existing) {
      existing.helpful++;
      existing.updatedAt = now;
      this.persist();
      return { item: existing, deduped: true };
    }
    const item: PlaybookItem = {
      id: `p${this.nextId++}`,
      section,
      text: clean,
      helpful: 0,
      harmful: 0,
      ...(evidence ? { evidence } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(item);
    // Переполнение: вытесняем самый вредный/старый, а не молча режем свежий.
    if (this.items.length > PLAYBOOK_MAX_ITEMS) {
      const victim = [...this.items]
        .sort((a, b) => a.helpful - a.harmful - (b.helpful - b.harmful) || a.updatedAt.localeCompare(b.updatedAt))[0];
      this.items = this.items.filter((it) => it !== victim);
    }
    this.persist();
    return { item, deduped: false };
  }

  /** Правит текст и/или счётчик. */
  update(id: string, patch: { text?: string; counter?: "helpful" | "harmful" }): PlaybookItem | null {
    this.ensureLoaded();
    const item = this.items.find((it) => it.id === id);
    if (!item) return null;
    if (patch.text !== undefined) item.text = clampItem(patch.text);
    if (patch.counter) item[patch.counter]++;
    item.updatedAt = new Date().toISOString();
    this.persist();
    return item;
  }

  remove(id: string): boolean {
    this.ensureLoaded();
    const before = this.items.length;
    this.items = this.items.filter((it) => it.id !== id);
    if (this.items.length === before) return false;
    this.persist();
    return true;
  }

  /** Блок промпта; null — playbook пуст. */
  renderBlock(): PromptBlock | null {
    this.ensureLoaded();
    if (this.items.length === 0) return null;
    const lines = ["## Playbook (experimental, curated by you)"];
    let used = lines[0]!.length;
    for (const it of this.list()) {
      const line = `- [${it.id}] (${it.section}) ${it.text} (helpful ${it.helpful}, harmful ${it.harmful})`;
      if (used + line.length + 1 > PLAYBOOK_INJECT_CHARS) break;
      lines.push(line);
      used += line.length + 1;
    }
    const content = lines.join("\n");
    return {
      source: "core",
      label: "playbook",
      content,
      priority: "normal",
      essential: false,
      estimatedTokens: estimateTokens(content),
    };
  }

  private persist(): void {
    const payload: PlaybookFile = { version: 1, nextId: this.nextId, items: this.items };
    let text = JSON.stringify(payload, null, 2);
    if (text.length > PLAYBOOK_MAX_CHARS) {
      // Режем с конца: freshness/relevance уже отсортированы при инъекции.
      const trimmed = [...this.items]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, Math.max(1, Math.floor(PLAYBOOK_MAX_ITEMS / 2)));
      this.items = trimmed;
      text = JSON.stringify({ version: 1, nextId: this.nextId, items: this.items } satisfies PlaybookFile, null, 2);
    }
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmp = join(dirname(this.filePath), `.playbook.${process.pid}.tmp`);
      writeFileSync(tmp, text, "utf-8");
      renameSync(tmp, this.filePath);
    } catch {
      this.diagnostic("playbook: write failed");
    }
  }
}

/** Один экземпляр на путь в процессе: тул и промпт видят одно состояние. */
const registry = new Map<string, Playbook>();

export function getPlaybook(
  filePath: string,
  onDiagnostic?: (cause: string) => void,
): Playbook {
  let book = registry.get(filePath);
  if (!book) {
    book = new Playbook(filePath, onDiagnostic);
    registry.set(filePath, book);
  } else if (onDiagnostic) {
    // Синглтон уже создан — не теряем канал диагностики позднего вызывающего.
    book.setDiagnostic(onDiagnostic);
  }
  return book;
}

/** Только для тестов: сброс процесса. */
export function resetPlaybookRegistry(): void {
  registry.clear();
}
