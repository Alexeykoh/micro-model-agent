// Дефолты слоя решений (Jev / System One): выключен по умолчанию, отдельный
// домен — Jev не чат-модель и не должен попадать в выбор основной модели агента.
import type { DecisionConfig } from "./types-decision";

export const DECISION_DEFAULTS: DecisionConfig = {
  enabled: false,
  // OpenCode Zen: тот же ключ, что у Console; TypeSafe upstream в части
  // регионов отдаёт 451 (проверено живьём).
  provider: "opencode",
  // Пусто = endpoint провайдера по умолчанию.
  endpoint: "",
  apiKey: "",
  model: "jev-1.14",
  timeoutMs: 8000,
  minConfidence: 0,
};
