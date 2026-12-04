// Нормализация плагинного UI-блока на сервере: закрытый набор узлов,
// санитайзинг текста и жёсткие лимиты до записи в журнал и SSE-broadcast.
// Клиент — вторая линия защиты, но источником правды остаётся сервер.
import type { UiAction, UiCard, UiNode } from "../types";
import { redactContextSecrets } from "../../core/api";
import { stripAnsi } from "../../ui/line-math";

/** Лимиты спеки §4.1. Меньше — дешевле журнал и DOM. */
export const UI_BLOCK_LIMITS = {
  bytes: 16 * 1024,
  depth: 4,
  nodes: 200,
  tableRows: 100,
  tableCols: 12,
  text: 8000,
  actions: 5,
  kvRows: 100,
  listItems: 100,
  cardItems: 8,
} as const;

interface Ctx {
  nodes: number;
  truncated: boolean;
}

function text(value: unknown, ctx: Ctx): string {
  if (typeof value !== "string") return "";
  let out = redactContextSecrets(stripAnsi(value));
  if (out.length > UI_BLOCK_LIMITS.text) {
    out = out.slice(0, UI_BLOCK_LIMITS.text);
    ctx.truncated = true;
  }
  return out;
}

function int(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeActions(raw: unknown, ctx: Ctx): UiAction[] {
  if (!Array.isArray(raw)) return [];
  const out: UiAction[] = [];
  for (const item of raw) {
    if (out.length >= UI_BLOCK_LIMITS.actions) {
      ctx.truncated = true;
      break;
    }
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = text(r.id, ctx).trim();
    const label = text(r.label, ctx).trim();
    if (!id || !label) continue;
    const style =
      r.style === "primary" || r.style === "danger" || r.style === "default"
        ? r.style
        : undefined;
    const confirm = text(r.confirm, ctx).trim();
    out.push({ id, label, ...(style ? { style } : {}), ...(confirm ? { confirm } : {}) });
  }
  return out;
}

function normalizeValueNode(raw: unknown, ctx: Ctx, depth: number): UiNode | null {
  if (!raw || typeof raw !== "object") return null;
  if (depth > UI_BLOCK_LIMITS.depth) {
    ctx.truncated = true;
    return null;
  }
  if (++ctx.nodes > UI_BLOCK_LIMITS.nodes) {
    ctx.truncated = true;
    return null;
  }
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case "text":
      return { kind: "text", text: text(r.text, ctx) };
    case "markdown":
      return { kind: "markdown", text: text(r.text, ctx) };
    case "code": {
      const lang = text(r.lang, ctx).slice(0, 32).trim();
      return { kind: "code", text: text(r.text, ctx), ...(lang ? { lang } : {}) };
    }
    case "kv": {
      if (!Array.isArray(r.rows)) return null;
      const rows: Array<{ key: string; value: string }> = [];
      for (const row of r.rows) {
        if (rows.length >= UI_BLOCK_LIMITS.kvRows) {
          ctx.truncated = true;
          break;
        }
        if (!row || typeof row !== "object") continue;
        const rr = row as Record<string, unknown>;
        rows.push({ key: text(rr.key, ctx), value: text(rr.value, ctx) });
      }
      return { kind: "kv", rows };
    }
    case "list": {
      if (!Array.isArray(r.items)) return null;
      const items: UiNode[] = [];
      for (const item of r.items) {
        if (items.length >= UI_BLOCK_LIMITS.listItems) {
          ctx.truncated = true;
          break;
        }
        const node = normalizeValueNode(item, ctx, depth + 1);
        if (node) items.push(node);
      }
      return r.ordered === true ? { kind: "list", items, ordered: true } : { kind: "list", items };
    }
    case "table": {
      if (!Array.isArray(r.columns) || !Array.isArray(r.rows)) return null;
      const columns = r.columns.slice(0, UI_BLOCK_LIMITS.tableCols).map((c) => text(c, ctx));
      if (r.columns.length > UI_BLOCK_LIMITS.tableCols) ctx.truncated = true;
      const rows: string[][] = [];
      for (const row of r.rows) {
        if (rows.length >= UI_BLOCK_LIMITS.tableRows) {
          ctx.truncated = true;
          break;
        }
        if (!Array.isArray(row)) continue;
        const cells = row.slice(0, UI_BLOCK_LIMITS.tableCols).map((c) => text(c, ctx));
        if (row.length > UI_BLOCK_LIMITS.tableCols) ctx.truncated = true;
        rows.push(cells);
      }
      return { kind: "table", columns, rows };
    }
    case "callout": {
      const tone = r.tone === "warn" || r.tone === "error" ? r.tone : "info";
      const title = text(r.title, ctx).trim();
      return { kind: "callout", tone, ...(title ? { title } : {}), text: text(r.text, ctx) };
    }
    case "progress": {
      const max = Math.max(1, int(r.max, 100));
      const value = Math.min(max, Math.max(0, int(r.value, 0)));
      const label = text(r.label, ctx).trim();
      return { kind: "progress", value, max, ...(label ? { label } : {}) };
    }
    case "cards": {
      if (!Array.isArray(r.cards)) return null;
      const cards: UiCard[] = [];
      for (const item of r.cards) {
        if (cards.length >= UI_BLOCK_LIMITS.cardItems) {
          ctx.truncated = true;
          break;
        }
        if (!item || typeof item !== "object") continue;
        const rr = item as Record<string, unknown>;
        const title = text(rr.title, ctx).trim();
        if (!title) continue;
        const icon = text(rr.icon, ctx).trim().slice(0, 32);
        const value = text(rr.value, ctx).trim();
        const detail = text(rr.detail, ctx).trim();
        const tone = rr.tone === "warn" || rr.tone === "error" ? rr.tone : undefined;
        cards.push({
          title,
          ...(icon ? { icon } : {}),
          ...(value ? { value } : {}),
          ...(detail ? { detail } : {}),
          ...(tone ? { tone } : {}),
        });
      }
      const n = int(r.columns, 3);
      const columns = n === 2 || n === 4 ? n : 3;
      return { kind: "cards", columns, cards };
    }
    case "actions":
      return { kind: "actions", actions: normalizeActions(r.actions, ctx) };
    default:
      // Неизвестный kind — блок не рисуем и причину пишет вызывающий.
      return null;
  }
}

/** Сжать узел, если он всё ещё больше лимита байт: оставить текстовое начало. */
function fitBytes(node: UiNode, ctx: Ctx): UiNode {
  if (JSON.stringify(node).length <= UI_BLOCK_LIMITS.bytes) return node;
  ctx.truncated = true;
  const parts: string[] = [];
  const collect = (n: UiNode): void => {
    switch (n.kind) {
      case "text":
      case "markdown":
      case "code":
        parts.push(n.text);
        break;
      case "kv":
        for (const row of n.rows) parts.push(`${row.key}: ${row.value}`);
        break;
      case "callout":
        parts.push([n.title, n.text].filter(Boolean).join(" — "));
        break;
      case "list":
        for (const item of n.items) collect(item);
        break;
      case "table":
        for (const row of n.rows) parts.push(row.join(" · "));
        break;
      case "cards":
        for (const card of n.cards) parts.push([card.title, card.value, card.detail].filter(Boolean).join(" · "));
        break;
      default:
        break;
    }
  };
  collect(node);
  const joined = parts.join("\n").slice(0, UI_BLOCK_LIMITS.text);
  return { kind: "text", text: joined };
}

/**
 * Валидирует и нормализует узел. `null` — узел невалиден целиком (неизвестный
 * kind, не объект): блок отбрасывается, причина пишется в диагностику.
 */
export function normalizeUiNode(raw: unknown): { node: UiNode | null; truncated: boolean } {
  const ctx: Ctx = { nodes: 0, truncated: false };
  const node = normalizeValueNode(raw, ctx, 0);
  if (!node) return { node: null, truncated: ctx.truncated };
  return { node: fitBytes(node, ctx), truncated: ctx.truncated };
}
