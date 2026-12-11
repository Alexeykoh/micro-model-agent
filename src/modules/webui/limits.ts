// Транспортные лимиты web-поверхности (тело, кап очереди).
//
// Отдельным модулем, чтобы `state.ts` и `util.ts` оба читали `MAX_BODY_BYTES`,
// не импортируя друг друга (это ребро было одним из двух webui-циклов).
import { DEFAULT_MAX_BODY_BYTES, MAX_BODY_BYTES } from "../../runtime/http-body";

/**
 * Максимум байт тела запроса. Хватает на крупные вложения, но не на
 * «10 × 50 МБ»: прежний общий кап 768 МБ давал OOM на tokenless loopback.
 * Поверх капа — семафор больших чтений (`runtime/http-body`).
 */
export { MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES } from "../../runtime/http-body";

/** Кап тела для маршрута сообщений (картинки включены в общий кап). */
export const MESSAGE_MAX_BODY_BYTES = MAX_BODY_BYTES;

/**
 * Кап тела по маршруту. Ключ — `METHOD /path`; всё остальное — дефолтный кап.
 * Знание о маршрутах живёт здесь, чтобы чтение тела было одной точкой.
 */
const ROUTE_BODY_CAPS: Record<string, number> = {
  "POST /api/message": MESSAGE_MAX_BODY_BYTES,
};

/** Кап тела для маршрута (по методу и пути). */
export function bodyCapFor(method: string | undefined, pathname: string): number {
  if (!method) return DEFAULT_MAX_BODY_BYTES;
  return ROUTE_BODY_CAPS[`${method.toUpperCase()} ${pathname}`] ?? DEFAULT_MAX_BODY_BYTES;
}

/**
 * Максимум сообщений в очереди входящих (`POST /api/message` во время хода).
 * Хвост сверх капа отклоняется `429 queue_full` — очередь не должна расти
 * безгранично, пока пользователь спамит в долгий ход.
 * Источник — нейтральный runtime-слой (`RunPool` живёт там же).
 */
export { MAX_QUEUE_LENGTH } from "../../runtime/run-pool/limits";
