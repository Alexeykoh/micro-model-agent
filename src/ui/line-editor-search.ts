/**
 * Reverse-i-search по истории ввода: Ctrl+R ищет назад, повторный Ctrl+R
 * листает совпадения, печать сужает запрос, Enter принимает, Esc отменяет.
 *
 * Вынесено из `line-editor-input.ts` (правило 6): состояние поиска живёт
 * здесь, редактор лишь делегирует клавиши и даёт промпт под баннер.
 */
import { charLen } from "./line-math";
import type { LineBuffer } from "./line-editor-buffer";

/** Всё, что поиску нужно от редактора (узкий вид `InputDeps`). */
export interface SearchDeps {
  buf: LineBuffer;
  getPrompt(): string;
  setPrompt(prompt: string): void;
  render(): void;
}

/** Индексы совпадений в истории, от новых к старым. Пустой запрос — вся история. */
export function searchHistory(history: string[], query: string): number[] {
  const q = query.toLowerCase();
  const out: number[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (!q || history[i].toLowerCase().includes(q)) out.push(i);
  }
  return out;
}

/** Баннер режима поиска вместо обычного промпта (формат — как в readline). */
export function searchPrompt(query: string): string {
  return `(reverse-i-search)\`${query}': `;
}

interface SearchState {
  query: string;
  matches: number[];
  pos: number;
  savedLines: string[];
  savedRow: number;
  savedCol: number;
  basePrompt: string;
}

/**
 * Контроллер инкрементального поиска назад по `buf.history`.
 * `handleKey` — true, если клавиша поглощена поиском.
 */
export class ReverseSearchController {
  private st: SearchState | null = null;

  constructor(private readonly deps: SearchDeps) {}

  get active(): boolean {
    return this.st !== null;
  }

  /** Текущий запрос (для тестов и отладки). */
  get query(): string {
    return this.st?.query ?? "";
  }

  /**
   * Ctrl+R: старт (запрос = текущий текст буфера) или следующее, более
   * старое совпадение. Возвращает false в question-режиме — там свой ввод.
   */
  cycle(inQuestion: boolean): void {
    if (inQuestion) return;
    const d = this.deps;
    if (!this.st) {
      const current = d.buf.lines.join("\n");
      d.buf.completion = null;
      this.st = {
        query: current,
        matches: [],
        pos: 0,
        savedLines: d.buf.lines.slice(),
        savedRow: d.buf.row,
        savedCol: d.buf.col,
        basePrompt: d.getPrompt(),
      };
      this.refresh();
      if (this.st.matches.length > 0) this.apply(this.st.matches[0]);
      else this.show();
      return;
    }
    if (this.st.matches.length === 0) {
      this.show();
      return;
    }
    this.st.pos = (this.st.pos + 1) % this.st.matches.length;
    this.apply(this.st.matches[this.st.pos]);
  }

  handleKey(str: string, key: unknown): boolean {
    if (!this.st) return false;
    const k = (key ?? {}) as { name?: string; ctrl?: boolean; meta?: boolean };
    if (k?.name === "escape") {
      this.cancel();
      return true;
    }
    // Ctrl+C в поиске только гасит поиск: выход/аборт прогона здесь —
    // сюрприз (idle-Ctrl+C завершает процесс).
    if (k?.ctrl && k.name === "c") {
      this.cancel();
      return true;
    }
    if (k?.ctrl && k.name === "r") {
      this.cycle(false);
      return true;
    }
    if (k?.name === "return" || k?.name === "enter") {
      this.accept();
      return true;
    }
    if (k?.name === "backspace") {
      this.erase();
      return true;
    }
    if (str && !k?.ctrl && !k?.meta && !/^[\u0000-\u001f\u007f]/.test(str)) {
      this.append(str);
      return true;
    }
    // Навигация и прочее — выйти из поиска, клавишу обработать обычно.
    this.exitKeep();
    return false;
  }

  /** Принять показанное: выйти из поиска, буфер оставить как есть. */
  accept(): void {
    if (!this.st) return;
    const d = this.deps;
    d.buf.completion = null;
    d.setPrompt(this.st.basePrompt);
    this.st = null;
    d.render();
  }

  /** Отмена: вернуть буфер и промпт как было до поиска. */
  cancel(): void {
    if (!this.st) return;
    const d = this.deps;
    d.buf.lines = this.st.savedLines.slice();
    d.buf.row = this.st.savedRow;
    d.buf.col = this.st.savedCol;
    d.buf.completion = null;
    d.setPrompt(this.st.basePrompt);
    this.st = null;
    d.render();
  }

  private exitKeep(): void {
    if (!this.st) return;
    const d = this.deps;
    d.setPrompt(this.st.basePrompt);
    this.st = null;
    d.render();
  }

  private append(text: string): void {
    if (!this.st) return;
    this.st.query += text;
    this.refresh();
    if (this.st.matches.length > 0) {
      this.st.pos = 0;
      this.apply(this.st.matches[0]);
    } else {
      this.showText(this.st.query);
    }
  }

  private erase(): void {
    if (!this.st) return;
    this.st.query = this.st.query.slice(0, -1);
    this.refresh();
    if (this.st.matches.length > 0) {
      this.st.pos = 0;
      this.apply(this.st.matches[0]);
    } else {
      this.showText(this.st.query);
    }
  }

  private refresh(): void {
    if (!this.st) return;
    this.st.matches = searchHistory(this.deps.buf.history, this.st.query);
    this.st.pos = 0;
  }

  private apply(index: number): void {
    if (!this.st) return;
    const d = this.deps;
    const entry = d.buf.history[index] ?? "";
    d.buf.lines = entry.split("\n");
    if (d.buf.lines.length === 0) d.buf.lines = [""];
    d.buf.row = d.buf.lines.length - 1;
    d.buf.col = charLen(d.buf.lines[d.buf.row]);
    this.show();
  }

  private showText(text: string): void {
    if (!this.st) return;
    const d = this.deps;
    d.buf.lines = [text];
    d.buf.row = 0;
    d.buf.col = charLen(text);
    this.show();
  }

  private show(): void {
    if (!this.st) return;
    this.deps.setPrompt(searchPrompt(this.st.query));
    this.deps.render();
  }
}
