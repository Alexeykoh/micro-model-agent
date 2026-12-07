// Начальное состояние «играет музыка» пишется в SSE-поток сразу при открытии,
// чтобы вкладка не ждала первого интервала опроса детектора.
import type { ServerResponse } from "node:http";

export function writeNowPlayingGreeting(res: ServerResponse, playing: boolean): void {
  res.write(`event: now_playing\ndata: ${JSON.stringify({ type: "now_playing", ts: Date.now(), playing, initial: true })}\n\n`);
}
