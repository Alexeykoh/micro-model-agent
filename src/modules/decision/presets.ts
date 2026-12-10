// Endpoint'ы System One по провайдеру. Пустой `decision.endpoint` — пресет.
import type { DecisionProvider } from "../../config/types-decision";

/** Endpoint System One для провайдера. */
export const DECISION_ENDPOINTS: Record<DecisionProvider, string> = {
  // OpenCode Zen: один ключ с Console, модели jev-1.14 / jev-1.13(-free).
  opencode: "https://opencode.ai/inference/systemone/v1/systemone",
  // Upstream TypeSafe AI (в части регионов 451).
  typesafe: "https://api.typesafe.ai/v1/systemone",
};

/** Явный endpoint из конфига важнее пресета; пусто — пресет провайдера. */
export function resolveDecisionEndpoint(
  provider: DecisionProvider | undefined,
  endpoint: string | undefined,
): string {
  const explicit = (endpoint ?? "").trim();
  if (explicit) return explicit;
  return DECISION_ENDPOINTS[provider ?? "opencode"];
}
