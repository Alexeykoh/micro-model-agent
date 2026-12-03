// HTTP-обёртка `POST /api/message`: парсинг, троттл, маппинг в SubmitOutcome.
import type { IncomingMessage, ServerResponse } from "node:http";
import { t } from "../../../i18n/index";
import type {
  ConfigStore,
  HttpTransport,
  RuntimeState,
  SessionStore,
  SseTransport,
  WorkspaceStore,
} from "../state";
import { readBody, requestError, sendJson, parseMessageBody } from "../util";
import { extractSessionId, activeSessionOf } from "./session-post";
import { submitTurnFromHost, type SubmitOutcome } from "./turns";

/** Единый маппинг исхода хода в HTTP (пустой ввод — no-op с подсказкой). */
function sendOutcome(res: ServerResponse, outcome: SubmitOutcome): void {
  if (outcome.ok) {
    sendJson(res, 202, {
      ok: true,
      sessionId: outcome.sessionId,
      ...(outcome.queued !== undefined ? { queued: outcome.queued } : {}),
      ...(outcome.queuedForSession !== undefined
        ? { queuedForSession: outcome.queuedForSession }
        : {}),
      ...(outcome.id ? { id: outcome.id } : {}),
      ...(outcome.display ? { display: outcome.display } : {}),
      ...(outcome.steered ? { steered: true } : {}),
    });
    return;
  }
  if (outcome.error === "empty") {
    sendJson(res, 200, { ok: true, noop: true, notice: t("web.message_empty") });
    return;
  }
  sendJson(res, outcome.status, { error: outcome.error });
}

/**
 * `POST /api/message`: валидация, per-session троттл, диспатч хода.
 * Троттл — на сессию, не на процесс (аудит §6.9).
 */
export function handleMessagePost(
  req: IncomingMessage,
  res: ServerResponse,
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
): void {
  readBody(req, s.maxBodyBytes)
    .then(async (raw) => {
      const body = parseMessageBody(raw);
      if ("error" in body) {
        if (body.error === "empty") {
          sendJson(res, 200, { ok: true, noop: true, notice: t("web.message_empty") });
          return;
        }
        sendJson(res, 400, { error: body.error });
        return;
      }
      const target = extractSessionId(raw) ?? activeSessionOf(s) ?? "";
      if (target && s.minPostIntervalMs > 0) {
        const last = s.lastPostTs.get(target) ?? 0;
        if (Date.now() - last < s.minPostIntervalMs) {
          sendJson(res, 429, { error: "rate_limited" });
          return;
        }
        s.lastPostTs.set(target, Date.now());
      }
      const opts = {
        ...(body.images.length ? { images: body.images } : {}),
        ...(target ? { sessionId: target } : {}),
        ...(body.clientId ? { clientId: body.clientId } : {}),
        ...(body.clientTz ? { clientTz: body.clientTz } : {}),
      };
      // Steer — только web-путь: HostBridge остаётся queue-only (INV-ST8).
      const outcome =
        body.display === "steer"
          ? await submitTurnFromHost(s, body.text, { ...opts, display: "steer" }, true)
          : s.bridge
            ? ((await s.bridge.submit(body.text, {
                ...opts,
                display: body.display === "strip" ? "strip" : undefined,
              })) as SubmitOutcome)
            : await submitTurnFromHost(s, body.text, {
                ...opts,
                display: body.display === "strip" ? "strip" : undefined,
              });
      sendOutcome(res, outcome);
    })
    .catch((err: unknown) => {
      requestError(req, res, err);
    });
}
