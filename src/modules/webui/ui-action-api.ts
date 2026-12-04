// `POST /api/ui/action` — клик по действию в плагинном UI-блоке.
// Одно действие на блок в полёте, жёсткий таймаут и честные HTTP-коды:
// исключение плагина не роняет ход и не выглядит как «ничего не произошло».
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PluginHookContext, UiBlock } from "../types";
import type { WebPluginManager } from "./state-contracts";
import type { WebSessionManager } from "./state-session";
import type { Logger } from "../../logger/app-logger";
import { readJsonBody } from "./http/body";
import { sendJson } from "./util";

/** Предел обработчика действия (спека §4.4). */
export const UI_ACTION_TIMEOUT_MS = 10_000;

/** Роль состояния, которой хватает обработчику действия (не god-state). */
export interface UiActionState {
  uiBlocks: Map<string, UiBlock>;
  uiActionsInFlight: Set<string>;
  plugins?: WebPluginManager;
  sessionManager?: WebSessionManager;
  workspace?: string;
  logger?: Logger;
  maxBodyBytes: number;
}

interface ActionBody {
  sessionId: string;
  blockId: string;
  actionId: string;
}

function parseBody(body: unknown): ActionBody | null {
  if (!body || typeof body !== "object") return null;
  const r = body as Record<string, unknown>;
  const sessionId = typeof r.sessionId === "string" ? r.sessionId.trim() : "";
  const blockId = typeof r.blockId === "string" ? r.blockId.trim() : "";
  const actionId = typeof r.actionId === "string" ? r.actionId.trim() : "";
  if (!sessionId || !blockId || !actionId) return null;
  return { sessionId, blockId, actionId };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Гонка с таймаутом; таймер всегда снимается, чтобы процесс не висел. */
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("action_timeout"), { timeout: true })), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Синхронный вход роутера: ошибку чтения тела/гонки превращаем в 500. */
export function handleUiActionRoute(
  req: IncomingMessage,
  res: ServerResponse,
  s: UiActionState,
): void {
  void handleUiActionPost(req, res, s).catch(() => {
    if (!res.headersSent) sendJson(res, 500, { error: "action_failed" });
  });
}

/**
 * Обрабатывает клик. Плагин ищется по имени из серверного блока, а не из тела:
 * клиент не может выбрать чужой обработчик.
 */
export async function handleUiActionPost(
  req: IncomingMessage,
  res: ServerResponse,
  s: UiActionState,
  timeoutMs: number = UI_ACTION_TIMEOUT_MS,
): Promise<void> {
  const plugins: WebPluginManager | undefined = s.plugins;
  if (!plugins?.runOnWebAction) {
    sendJson(res, 503, { error: "plugins_unavailable" });
    return;
  }
  let body: ActionBody | null = null;
  try {
    body = parseBody(await readJsonBody(req, s.maxBodyBytes));
  } catch {
    body = null;
  }
  if (!body) {
    sendJson(res, 400, { error: "bad_request" });
    return;
  }
  const block = s.uiBlocks.get(body.blockId);
  if (!block || block.sessionId !== body.sessionId) {
    sendJson(res, 404, { error: "block_not_found" });
    return;
  }
  if (s.uiActionsInFlight.has(block.id)) {
    sendJson(res, 409, { error: "action_in_flight" });
    return;
  }
  s.uiActionsInFlight.add(block.id);
  const ctx: PluginHookContext = {
    logger: s.logger,
    sessionManager: s.sessionManager?.get?.(body.sessionId) ?? null,
    baseDir: s.workspace,
  };
  try {
    const outcome = await withTimeout(plugins.runOnWebAction(ctx, block.plugin, body), timeoutMs);
    if (outcome === "no_plugin") {
      sendJson(res, 404, { error: "plugin_unavailable" });
      return;
    }
    if (outcome === "no_handler") {
      sendJson(res, 409, { error: "no_handler" });
      return;
    }
    sendJson(res, 200, { ok: true });
  } catch (err) {
    const timedOut = !!err && typeof err === "object" && "timeout" in err;
    const message = errorText(err);
    try {
      s.logger?.logSilent(
        "warn",
        `webui.ui_action: plugin "${block.plugin}" failed for ${block.id} — ${message}`,
      );
    } catch {
      /* диагностика не должна менять ответ */
    }
    if (timedOut) sendJson(res, 504, { error: "action_timeout" });
    else sendJson(res, 500, { error: "action_failed" });
  } finally {
    s.uiActionsInFlight.delete(block.id);
  }
}
