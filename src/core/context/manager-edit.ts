/**
 * Мутирующее редактирование истории для эксперимента «агентское редактирование
 * контекста» (`context` op=drop/pin/expand). Вынесено из `manager-history.ts`
 * (правило 6): класс-фасад остаётся в `manager.ts`.
 *
 * Инварианты: seq не переиспользуются (`MessageBook` — WeakMap), taint и ledger
 * не трогаются, выброшенное хранится в памяти до `expand`/вытеснения, а не
 * копируется в `session.jsonl`.
 */
import { estimateTokens } from "../../llm/token-counter";
import { getMessageText } from "../../llm/provider";
import type { Message } from "./message";
import type { ContextState } from "./manager-state";
import { estimatedTokens, invalidateEstimate } from "./manager-estimate";
import { stampSeq } from "./manager-history";

/** Максимальная доля истории, которую можно выбросить одним вызовом. */
export const DROP_MAX_FRACTION = 0.4;
/** Сколько выброшенных диапазонов держим для `expand`. */
export const DROP_MAX_HANDLES = 8;
/** Потолок токенов выброшенного (FIFO-вытеснение). */
export const DROP_MAX_TOKENS = 50_000;

/** Сохранённый диапазон для обратной операции. */
export interface DroppedRange {
  handle: string;
  messages: Message[];
  tokens: number;
  fromSeq: number;
  toSeq: number;
  conclusion: string;
  placeholder: Message;
}

export interface DropOptions {
  conclusion: string;
  /** Сколько свежих сообщений не трогать (KEEP_LAST_N). */
  protectTail: number;
  /** Вызов, который сейчас исполняется: его assistant(tool_calls) неудаляем. */
  activeCallId?: string;
}

export interface DropResult {
  ok: boolean;
  reason?: string;
  handle?: string;
  dropped: number;
  before: number;
  after: number;
}

/** Индексы неудаляемых сообщений: system, задача хода, хвост, in-flight пакет. */
function protectedIndexes(s: ContextState, opts: DropOptions): Set<number> {
  const set = new Set<number>();
  for (let i = 0; i < s.messages.length; i++) {
    if (s.messages[i]!.role === "system") set.add(i);
  }
  const tailFrom = Math.max(0, s.messages.length - opts.protectTail);
  for (let i = tailFrom; i < s.messages.length; i++) set.add(i);
  // Первое user-сообщение текущего хода — это задача; выбросить её нельзя.
  for (let i = 0; i < s.messages.length; i++) {
    const m = s.messages[i]!;
    if (m.role === "user" && s.book.seqOf(m) >= s.book.getTurnStartSeq()) {
      set.add(i);
      break;
    }
  }
  // Assistant(tool_calls) текущего вызова и всё после него.
  if (opts.activeCallId) {
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const calls = s.messages[i]!.tool_calls;
      if (calls?.some((c) => c.id === opts.activeCallId)) {
        for (let j = i; j < s.messages.length; j++) set.add(j);
        break;
      }
    }
  }
  return set;
}

function rangeIndexes(s: ContextState, fromSeq: number, toSeq: number): [number, number] | null {
  let start = -1;
  let end = -1;
  for (let i = 0; i < s.messages.length; i++) {
    const seq = s.book.seqOf(s.messages[i]!);
    if (seq >= fromSeq && seq <= toSeq) {
      if (start < 0) start = i;
      end = i;
    }
  }
  return start < 0 ? null : [start, end];
}

/** Убирает диапазон и ставит заглушку; после — сохраняет диапазон для `expand`. */
export function dropMessages(
  s: ContextState,
  fromSeq: number,
  toSeq: number,
  opts: DropOptions,
): DropResult {
  const before = estimatedTokens(s);
  const base = { dropped: 0, before, after: before };
  if (!opts.conclusion.trim()) return { ...base, ok: false, reason: "conclusion is required" };
  if (toSeq < fromSeq) return { ...base, ok: false, reason: "toSeq < fromSeq" };
  const range = rangeIndexes(s, fromSeq, toSeq);
  if (!range) return { ...base, ok: false, reason: "no messages in seq range" };
  const [startIdx, endIdx] = range;

  const protectedSet = protectedIndexes(s, opts);
  for (let i = startIdx; i <= endIdx; i++) {
    if (protectedSet.has(i)) {
      return {
        ...base,
        ok: false,
        reason: "range touches protected tail, current turn task, system prompt or in-flight tool call",
      };
    }
  }
  const rangeMessages = s.messages.slice(startIdx, endIdx + 1);
  const pinned = rangeMessages.find((m) => s.pinnedSeqs.has(s.book.seqOf(m)));
  if (pinned) {
    return {
      ...base,
      ok: false,
      reason: `seq ${s.book.seqOf(pinned)} is pinned; unpin it first`,
    };
  }
  const rangeTokens = estimateTokens(
    rangeMessages.map((m) => getMessageText(m.content)).join("\n"),
  );
  // Доля считается по тексту самой истории, а не по state-wide оценке: та
  // включает system/tools и калибровочные поправки, из-за чего один и тот же
  // диапазон в разных поверхностях давал разные проценты.
  const historyTokens =
    estimateTokens(s.messages.map((m) => getMessageText(m.content)).join("\n")) || before;
  if (historyTokens > 0 && rangeTokens / historyTokens > DROP_MAX_FRACTION) {
    return {
      ...base,
      ok: false,
      reason: `range is ${Math.round((rangeTokens / historyTokens) * 100)}% of history; max is ${Math.round(
        DROP_MAX_FRACTION * 100,
      )}%`,
    };
  }

  const handle = `h${s.dropCounter++}`;
  const placeholder = stampSeq(s, {
    role: "user",
    content: `[Compacted range seq ${fromSeq}..${toSeq} (ctx:${handle}) — ${opts.conclusion.trim()}]`,
  });
  s.messages.splice(startIdx, endIdx - startIdx + 1, placeholder);
  s.dropped.set(handle, {
    handle,
    messages: rangeMessages,
    tokens: rangeTokens,
    fromSeq,
    toSeq,
    conclusion: opts.conclusion.trim(),
    placeholder,
  });
  evictDropped(s);
  invalidateEstimate(s);
  return { ok: true, handle, dropped: rangeMessages.length, before, after: estimatedTokens(s) };
}

/** Возвращает выброшенный диапазон на место заглушки. 0 — заглушка уже ушла. */
export function restoreMessages(s: ContextState, handle: string): number {
  const rec = s.dropped.get(handle);
  if (!rec) return 0;
  const idx = s.messages.indexOf(rec.placeholder);
  if (idx < 0) {
    s.dropped.delete(handle);
    return 0;
  }
  s.messages.splice(idx, 1, ...rec.messages);
  s.dropped.delete(handle);
  invalidateEstimate(s);
  return rec.messages.length;
}

/** Помечает диапазон как невыбрасываемый агентом. Возвращает число seq. */
export function pinRange(s: ContextState, fromSeq: number, toSeq: number): number {
  let count = 0;
  for (const m of s.messages) {
    const seq = s.book.seqOf(m);
    if (seq >= fromSeq && seq <= toSeq) {
      s.pinnedSeqs.add(seq);
      count++;
    }
  }
  return count;
}

export function unpinRange(s: ContextState, fromSeq: number, toSeq: number): number {
  let count = 0;
  for (const seq of [...s.pinnedSeqs]) {
    if (seq >= fromSeq && seq <= toSeq) {
      s.pinnedSeqs.delete(seq);
      count++;
    }
  }
  return count;
}

/** FIFO-вытеснение: потолок по числу и токенам выброшенного. */
function evictDropped(s: ContextState): void {  while (s.dropped.size > DROP_MAX_HANDLES) {
    const oldest = s.dropped.keys().next().value;
    if (oldest === undefined) return;
    s.dropped.delete(oldest);
  }
  let total = [...s.dropped.values()].reduce((sum, r) => sum + r.tokens, 0);
  while (total > DROP_MAX_TOKENS && s.dropped.size > 1) {
    const oldest = s.dropped.keys().next().value;
    if (oldest === undefined) return;
    total -= s.dropped.get(oldest)?.tokens ?? 0;
    s.dropped.delete(oldest);
  }
}

/**
 * Фасад экспериментальных мутаций для `ContextManager.editing`. Отдельный класс,
 * а не методы менеджера: `manager.ts` на потолке правила 6.
 */
export class ContextEditing {
  constructor(private readonly s: ContextState) {}

  drop(fromSeq: number, toSeq: number, opts: DropOptions): DropResult {
    return dropMessages(this.s, fromSeq, toSeq, opts);
  }

  restore(handle: string): number {
    return restoreMessages(this.s, handle);
  }

  pin(fromSeq: number, toSeq: number): number {
    return pinRange(this.s, fromSeq, toSeq);
  }

  unpin(fromSeq: number, toSeq: number): number {
    return unpinRange(this.s, fromSeq, toSeq);
  }

  get droppedCount(): number {
    return this.s.dropped.size;
  }

  get pinnedCount(): number {
    return this.s.pinnedSeqs.size;
  }

  get turnStartSeq(): number {
    return this.s.book.getTurnStartSeq();
  }

  /**
   * Анти-thrashing (спека §5): две операции подряд с сокращением <2% отключают
   * мутирующие операции до конца хода. `stats`/`note`/`pin` остаются.
   * @returns true, если лимит только что исчерпан (для `context_degraded`).
   */
  recordReduction(before: number, after: number): boolean {
    const ratio = before > 0 ? (before - after) / before : 0;
    this.s.contextEditStreak = ratio < 0.02 ? this.s.contextEditStreak + 1 : 0;
    if (this.s.contextEditStreak >= 2) {
      this.s.contextEditDisabledAt = this.s.book.getTurnStartSeq();
      return true;
    }
    return false;
  }

  /** Отключён ли тул на текущем ходу (после серии безрезультатных операций). */
  get disabled(): boolean {
    return this.s.contextEditDisabledAt === this.s.book.getTurnStartSeq();
  }
}
