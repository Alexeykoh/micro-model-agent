// `POST /api/dlp/preview`: показать, что DLP сделает с промптом до отправки.
// Чистый расчёт: без журнала хода, без изменения карты токенов и без записи
// в session.jsonl. Цель — активный провайдер и живой конфиг (как у egress-guard).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppConfig } from "../../../config/types";
import { activeProviderEndpoint } from "../../providers/endpoint";
import { machinePolicyContext } from "../../security/data-policy/context";
import { DEFAULT_DATA_POLICY } from "../../security/data-policy/defaults";
import { isTrustedHost, providerHost } from "../../security/data-policy/egress-provider";
import { previewPromptText } from "../../security/data-policy/preview";
import type { DataPolicyConfig, EgressTarget } from "../../security/data-policy/types";
import { readJsonBody } from "../http/body";
import type { WebUiState } from "../state";
import { MAX_MESSAGE_CHARS, requestError, sendJson } from "../util";

type PreviewStore = Pick<WebUiState, "config" | "workspace" | "maxBodyBytes">;

function activeTarget(config: AppConfig | undefined, policy: DataPolicyConfig): EgressTarget {
  const endpoint = activeProviderEndpoint(config?.provider);
  const host = providerHost(endpoint.baseUrl);
  const trusted = host !== undefined && isTrustedHost(host, policy.trustedHosts);
  return { kind: "provider", trusted, ...(host ? { host } : {}) };
}

/** Обработчик `POST /api/dlp/preview` с телом `{ text }`. */
export function handleDlpPreviewPost(
  req: IncomingMessage,
  res: ServerResponse,
  s: PreviewStore,
): void {
  readJsonBody(req, s.maxBodyBytes)
    .then((body) => {
      if (!body) {
        sendJson(res, 400, { error: "invalid JSON" });
        return;
      }
      const raw = typeof body.text === "string" ? body.text : "";
      const text = raw.slice(0, MAX_MESSAGE_CHARS);
      const policy = s.config?.security?.dataPolicy ?? DEFAULT_DATA_POLICY;
      const target = activeTarget(s.config, policy);
      const ctx = machinePolicyContext(s.workspace ?? process.cwd());
      const preview = previewPromptText(text, policy, target, ctx);
      sendJson(res, 200, { ...preview, truncated: raw.length > MAX_MESSAGE_CHARS });
    })
    .catch((err: unknown) => {
      requestError(req, res, err);
    });
}
