// SSE-поток `/events` `mma web`: приветствие, cap клиентов, heartbeat.
// Вынесено из `server.ts`, чтобы диспетчер (rule 6: ≤300 строк) не рос.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebUiState } from "./state";
import { sendJson } from "./util";
import { sessionStatus } from "./session/session-status";
import { writeSkillsGreeting } from "./skills-events";
import { writeNowPlayingGreeting } from "./music-greeting";
import { getMusicState } from "../../core/api/music-state.js";

/**
 * Открывает SSE-поток. Backpressure: `res.write() === false` — буфер сокета
 * полон (медленный/виснущий читатель). Дропаем клиента сразу, а не копим
 * события безгранично — живой вид не стоит OOM.
 */
export function handleEvents(req: IncomingMessage, res: ServerResponse, s: WebUiState): void {
  if (s.clients.size >= s.maxClients) {
    sendJson(res, 503, { error: "too many clients" });
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const greeted =
    res.write("retry: 1200\n\n") &&
    res.write(`event: state\ndata: ${JSON.stringify({ ts: Date.now(), ...sessionStatus(s) })}\n\n`);
  if (!greeted) {
    res.end();
    return;
  }
  if (s.skills) writeSkillsGreeting(res, s.skills, s.sessionManager?.list() ?? []);
  writeNowPlayingGreeting(res, getMusicState());
  s.clients.add(res);
  const hb = setInterval(() => {
    try {
      if (!res.write(`: hb ${Date.now()}\n\n`)) dropClient(res, s);
    } catch {
      dropClient(res, s); // клиент отвалился — heartbeat больше не нужен
    }
  }, 15_000);
  const close = (): void => {
    clearInterval(hb);
    s.clients.delete(res);
  };
  req.on("close", close);
  res.on("close", close);
}

/** Убирает медленного/битого SSE-клиента и закрывает его ответ. */
export function dropClient(res: ServerResponse, s: WebUiState): void {
  s.clients.delete(res);
  try {
    res.end();
  } catch {
    /* уже ушёл */
  }
}
