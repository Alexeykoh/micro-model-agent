// Мост `ctx.webUi`: плагин добавляет/обновляет/убирает блок в чате `mma web`.
// Блок живёт в памяти (адресат действий) и в `session.jsonl` (переживает
// reload). Ошибка моста не влияет на ход агента — fail-open с диагностикой.
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type {
  UiAnchor,
  UiBlock,
  UiNode,
  WebUiBridge,
  WebUiBridgeBinder,
} from "../types";
import type { Logger } from "../../logger/app-logger";
import type { SessionLogEntry } from "../session/store";
import { broadcast } from "./state-sse";
import { normalizeUiNode } from "./ui-block-normalize";

/** Лимит блоков на сессию (старые вытесняются tombstone'ом). */
export const UI_BLOCKS_PER_SESSION = 200;

/** Структурный срез `WebUiState`, нужный мосту (тесты строят его без god-state). */
export interface UiBridgeHost {
  clients: Set<ServerResponse>;
  uiBlocks: Map<string, UiBlock>;
  logger?: Pick<Logger, "logSilent">;
  /** Per-session слоты прогонов: по ним отличаем блок хода от внеходного. */
  pool?: { busyIds(): string[] };
  sessionManager?: {
    getActive?(): string | null;
    appendLog?(entry: SessionLogEntry, id?: string): void;
  };
}

/**
 * Блок, эмитированный во время хода, клиент прячет до `turn_end` (P-F1 новой
 * спеки). Без пула (тестовый хост, ancillary surface) — false: старое поведение.
 */
function isDeferred(state: UiBridgeHost, sessionId: string): boolean {
  return state.pool?.busyIds().includes(sessionId) ?? false;
}

function log(state: UiBridgeHost, message: string, cause?: unknown): void {
  const text = cause === undefined ? message : `${message}: ${String(cause)}`;
  try {
    state.logger?.logSilent("warn", `webui.ui_block: ${text}`);
  } catch {
    /* логирование не должно ломать эмит */
  }
}

/** Пишет нормализованную запись; сбой журнала не отменяет live-блок. */
function persist(state: UiBridgeHost, block: UiBlock, removed: boolean): void {
  try {
    state.sessionManager?.appendLog?.(
      {
        ts: new Date(block.ts).toISOString(),
        type: "ui_block",
        source: "mma",
        module: "webui",
        blockId: block.id,
        plugin: block.plugin,
        anchor: block.anchor,
        node: removed ? undefined : block.node,
        truncated: block.truncated,
        ...(removed ? { removed: true } : {}),
      },
      block.sessionId,
    );
  } catch (e) {
    log(state, `journal write failed for ${block.id}`, e);
  }
}

/** Вытесняет самые старые блоки сессии, если упёрлись в лимит. */
function evictOverflow(state: UiBridgeHost, sessionId: string): void {
  const mine = [...state.uiBlocks.values()]
    .filter((b) => b.sessionId === sessionId)
    .sort((a, b) => a.ts - b.ts);
  while (mine.length >= UI_BLOCKS_PER_SESSION) {
    const victim = mine.shift();
    if (!victim) return;
    state.uiBlocks.delete(victim.id);
    persist(state, victim, true);
    broadcast(
      {
        type: "ui_block",
        ts: Date.now(),
        sessionId,
        op: "remove",
        blockId: victim.id,
        plugin: victim.plugin,
      },
      state,
    );
  }
}

function resolveAnchor(raw: unknown): UiAnchor {
  if (raw && typeof raw === "object") {
    const tool = (raw as Record<string, unknown>).tool;
    if (typeof tool === "string" && tool.trim()) return { tool: tool.trim().slice(0, 200) };
  }
  return "feed";
}

/**
 * Создаёт мост поверх состояния веба. Возвращает binder: диспетчер плагинов
 * привязывает его к имени плагина и сессии хука.
 */
export function createWebUiBridge(state: UiBridgeHost): WebUiBridgeBinder {
  function emit(
    plugin: string,
    ctxSessionId: string | undefined,
    node: UiNode,
    opts?: { sessionId?: string; anchor?: UiAnchor },
  ): string | null {
    const sessionId =
      opts?.sessionId || ctxSessionId || state.sessionManager?.getActive?.() || null;
    if (!sessionId) {
      log(state, `plugin "${plugin}" emit skipped: no session`);
      return null;
    }
    const normalized = normalizeUiNode(node);
    if (!normalized.node) {
      log(state, `plugin "${plugin}" emitted unsupported/invalid node`);
      return null;
    }
    evictOverflow(state, sessionId);
    const block: UiBlock = {
      schema: 1,
      id: `ub_${randomUUID()}`,
      sessionId,
      plugin,
      anchor: resolveAnchor(opts?.anchor),
      node: normalized.node,
      ts: Date.now(),
      ...(normalized.truncated ? { truncated: true } : {}),
    };
    state.uiBlocks.set(block.id, block);
    persist(state, block, false);
    broadcast(
      {
        type: "ui_block",
        ts: block.ts,
        sessionId,
        op: "add",
        blockId: block.id,
        plugin,
        deferred: isDeferred(state, sessionId),
        block,
      },
      state,
    );
    return block.id;
  }

  function update(plugin: string, id: string, node: UiNode): boolean {
    const existing = state.uiBlocks.get(id);
    if (!existing || existing.plugin !== plugin) return false;
    const normalized = normalizeUiNode(node);
    if (!normalized.node) {
      log(state, `plugin "${plugin}" update rejected: invalid node for ${id}`);
      return false;
    }
    const block: UiBlock = {
      ...existing,
      node: normalized.node,
      ts: Date.now(),
      ...(normalized.truncated ? { truncated: true } : {}),
    };
    state.uiBlocks.set(id, block);
    persist(state, block, false);
    broadcast(
      {
        type: "ui_block",
        ts: block.ts,
        sessionId: block.sessionId,
        op: "update",
        blockId: id,
        plugin,
        deferred: isDeferred(state, block.sessionId),
        block,
      },
      state,
    );
    return true;
  }

  function remove(plugin: string, id: string): boolean {
    const existing = state.uiBlocks.get(id);
    if (!existing || existing.plugin !== plugin) return false;
    state.uiBlocks.delete(id);
    persist(state, existing, true);
    broadcast(
      {
        type: "ui_block",
        ts: Date.now(),
        sessionId: existing.sessionId,
        op: "remove",
        blockId: id,
        plugin,
        deferred: isDeferred(state, existing.sessionId),
      },
      state,
    );
    return true;
  }

  return {
    bind(plugin: string, sessionId?: string): WebUiBridge {
      return {
        available: () => true,
        emit: (node, opts) => emit(plugin, sessionId, node, opts),
        update: (id, node) => update(plugin, id, node),
        remove: (id) => remove(plugin, id),
      };
    },
  };
}
