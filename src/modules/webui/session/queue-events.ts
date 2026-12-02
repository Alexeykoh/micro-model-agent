// Снимок очереди ввода для браузера: REST `GET /api/queue` и SSE `queue`.
//
// Отдельно от `queue-api` (правило ≤300 строк) и от `session-status`: `state`
// несёт только счётчики (`queued`/`queuedIds`), а текст отложенного сообщения
// едет этим событием — иначе каждый тик `state` раздувался бы телами сообщений.
import { broadcast, type RuntimeState, type SseTransport } from "../state";
import type { QueueDisplay } from "../../../runtime/run-pool/queued-message";

/** Переход, из-за которого пришёл снимок. Снимок — истина, `change` — подсказка. */
export type QueueChange = "add" | "edit" | "start" | "cancel";

/** Сообщение очереди в проводном виде: картинки — только числом. */
export interface QueueItemView {
  id: string;
  text: string;
  display: QueueDisplay;
  images: number;
  ts: number;
}

/** Текущий снимок очереди сессии (пустой массив — очередь пуста). */
export function queueView(s: RuntimeState, sessionId: string): QueueItemView[] {
  return s.pool.queueItems(sessionId).map((m) => ({
    id: m.id,
    text: m.text,
    display: m.display,
    images: m.images.length,
    ts: m.ts,
  }));
}

/** Рассылает `queue` всем клиентам: полный снимок + подсказка о переходе. */
export function pushQueue(
  s: RuntimeState & SseTransport,
  sessionId: string | null,
  change: QueueChange,
  changedId?: string,
): void {
  if (!sessionId) return;
  broadcast(
    {
      type: "queue",
      ts: Date.now(),
      sessionId,
      change,
      ...(changedId ? { changedId } : {}),
      items: queueView(s, sessionId),
    },
    s,
  );
}
