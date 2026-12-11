/**
 * Общие типы и хелперы тула `context` (эксперимент «агентское редактирование
 * контекста»). Вынесено, чтобы диспетчер, операции и drop-ветка не тянули друг
 * друга циклически (правило 6).
 */
import type { ToolContext, ToolResult } from "./types";
import type { ContextManager } from "../core/context/manager";

/** Операции тула. */
export const CONTEXT_OPS = [
  "stats",
  "compact",
  "forget_tools",
  "note",
  "playbook",
  "drop",
  "pin",
  "expand",
] as const;
export type ContextOp = (typeof CONTEXT_OPS)[number];

export const CONTEXT_OP_SET: ReadonlySet<string> = new Set(CONTEXT_OPS);

/** Секции блокнота и их лимиты в символах. Константы, не конфиг. */
export const NOTE_BLOCKS = ["task", "findings", "decisions", "dead_ends", "open_questions"] as const;
export type NoteBlock = (typeof NOTE_BLOCKS)[number];
export const NOTE_LIMITS: Record<NoteBlock, number> = {
  task: 400,
  findings: 1200,
  decisions: 600,
  dead_ends: 500,
  open_questions: 500,
};

/** Ключ standing-директивы блокнота. */
export function noteKey(block: NoteBlock): string {
  return `board:${block}`;
}

/** Сколько свежих сообщений неудаляемы (как в компакции). */
export const CONTEXT_PROTECT_TAIL = 6;

/** Причина `context_degraded`, когда анти-thrashing закрыл мутирующие ops. */
export const THRASH_CAUSE =
  "two context edits in a row reduced less than 2%; mutating ops disabled for this turn";

export interface ContextArgs {
  op?: unknown;
  reason?: unknown;
  focus?: unknown;
  keep?: unknown;
  block?: unknown;
  noteOp?: unknown;
  text?: unknown;
  playbookOp?: unknown;
  id?: unknown;
  section?: unknown;
  counter?: unknown;
  fromSeq?: unknown;
  toSeq?: unknown;
  conclusion?: unknown;
  on?: unknown;
  handle?: unknown;
  evidence?: unknown;
}

export interface ContextDeps {
  /** Пишет `context_edit` в session.jsonl (INV-13). */
  log: (op: string, detail: string) => void;
  /** Fail-open диагностика (INV-15). */
  diagnose: (cause: string, operation?: string) => void;
}

export type ContextHandler = (
  ctx: ToolContext,
  args: ContextArgs,
  deps: ContextDeps,
) => Promise<ToolResult>;

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function num(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function fail(output: string): ToolResult {
  return { success: false, output };
}

export function ok(output: string, data?: Record<string, unknown>): ToolResult {
  return data ? { success: true, output, data } : { success: true, output };
}

/** Менеджер обязателен: без него тул нечего делать (тестовый ctx — fail). */
export function manager(ctx: ToolContext): ContextManager | null {
  return ctx.contextManager ?? null;
}

/** Анти-thrashing: после двух безрезультатных правок мутирующие ops закрыты. */
export function editingDisabled(cm: ContextManager): ToolResult | null {
  if (!cm.editing.disabled) return null;
  return fail(
    "context editing is disabled for the rest of this turn: the last two edits reduced less than 2% each. Use op=stats or a different approach; editing re-enables on the next user turn.",
  );
}

/** Снимок блокнота для вывода/`stats`. */
export function boardSnapshot(cm: ContextManager): string {
  const parts: string[] = [];
  for (const block of NOTE_BLOCKS) {
    const text = cm.standingDirectives.get(noteKey(block));
    if (text) parts.push(text);
  }
  return parts.join("\n");
}

/** Текст блокнота в форме, которую модель увидит после компакции. */
export function formatNote(block: NoteBlock, text: string): string {
  return `[Context ${block}]\n${text}`;
}

/** Форматирование токенов для человека/модели: 18400 → 18.4k. */
export function fmtTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  const k = tokens / 1000;
  return `${k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
}
