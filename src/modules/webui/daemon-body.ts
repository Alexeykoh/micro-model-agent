// Тело запроса в daemon-адаптере. Раньше маршруты читали `MAX_BODY_BYTES`
// напрямую (768 МБ на любой POST) в обход `bodyCapFor`; здесь — тот же путь,
// что у обычного web: кап по `METHOD /path`, затем разбор JSON.
import type { IncomingMessage } from "node:http";
import { parseJsonBody } from "../../runtime/http-body";
import { readBody } from "./util";

/** Читает JSON-тело с маршрутным капом (`BodyTooLargeError` → 413 у вызывающего). */
export function readDaemonJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return readBody(req).then(parseJsonBody);
}
