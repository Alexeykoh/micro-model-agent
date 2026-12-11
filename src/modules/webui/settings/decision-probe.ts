// `POST /api/decision/test` — проба слоя решений (Jev) из настроек.
// Та же политика, что у setup-проб: rate-limit + SSRF-проверка endpoint.
import type { IncomingMessage, ServerResponse } from "node:http";
import { allowSetupProbe, validateProviderBaseUrl } from "../../../runtime/setup-policy";
import { probeDecision } from "../../decision/probe";
import { resolveDecisionEndpoint } from "../../decision/presets";
import { defaultOutputBus } from "../../../output";
import { requestError, sendJson } from "../util";
import type { ConfigStore } from "../state";

/** Ключ rate-limit: клиент + маршрут (не съедает лимит setup-проб). */
function clientKey(req: IncomingMessage): string {
  return `${req.socket?.remoteAddress ?? "unknown"}:decision`;
}

export function handleDecisionTest(
  req: IncomingMessage,
  res: ServerResponse,
  s: ConfigStore,
): void {
  const config = s.config;
  if (!config) {
    sendJson(res, 503, { ok: false, error: "config_unavailable" });
    return;
  }
  if (!allowSetupProbe(clientKey(req))) {
    sendJson(res, 429, { ok: false, error: "rate_limited" });
    return;
  }
  const endpoint = resolveDecisionEndpoint(
    config.decision?.provider,
    config.decision?.endpoint,
  );
  void (async () => {
    const urlError = await validateProviderBaseUrl(endpoint);
    if (urlError) {
      sendJson(res, 400, { ok: false, error: urlError });
      return;
    }
    const result = await probeDecision(config);
    if (!result.ok) {
      defaultOutputBus.log(
        "warn",
        "module:decision",
        `decision probe failed: ${result.error ?? "unknown"}`,
      );
    }
    sendJson(res, 200, result);
  })().catch((err: unknown) => requestError(req, res, err));
}
