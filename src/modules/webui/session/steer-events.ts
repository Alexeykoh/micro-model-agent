// Steering transport: SSE `steer` events, reconnect snapshot и fallback в очередь.
import type { IncomingMessage, ServerResponse } from "node:http";
import { broadcast, type RuntimeState, type SseTransport } from "../state";
import type { SteerEvent } from "../../../core/api/steer";
import { steerInbox } from "../../../runtime/run-pool/pool-steer";
import { pushQueue } from "./queue-events";
import { sendJson } from "../util";

type SteerState = RuntimeState & SseTransport;

/** Рассылает steering-событие всем клиентам. */
export function pushSteer(s: SteerState, e: SteerEvent): void {
  broadcast({ type: "steer", ts: Date.now(), ...e }, s);
}

/** Возвращает отложенные steering-элементы для снимка при boot/reconnect. */
export function steerSnapshot(s: RuntimeState, sessionId: string) {
  return steerInbox(s.pool).peek(sessionId);
}

/**
 * Переносит неизъятые steering-сообщения в обычную очередь на `turn_end`.
 * Ни одного сообщения не теряем: при переполнении очереди `enqueue` вернёт
 * null — тогда эмитим событие с `overflow` и причиной в диагностике.
 */
export function flushSteer(s: SteerState, sessionId: string | null): void {
  if (!sessionId) return;
  for (const item of steerInbox(s.pool).take(sessionId)) {
    const queued = s.pool.enqueue(sessionId, item.text, item.images, sessionId, "strip");
    pushSteer(s, {
      action: "fallback",
      sessionId,
      id: item.id,
      clientId: item.clientId,
      queueId: queued?.id,
      overflow: !queued,
    });
    if (queued) pushQueue(s, sessionId, "add", queued.id);
  }
}

/** `GET /api/steer?sessionId=…` — снимок pending-элементов. */
export function handleSteerGet(req: IncomingMessage, res: ServerResponse, s: RuntimeState): void {
  const url = new URL(req.url ?? "/", "http://localhost");
  const sessionId = url.searchParams.get("sessionId");
  sendJson(res, 200, {
    ok: true,
    items: sessionId ? steerSnapshot(s, sessionId) : [],
  });
}
