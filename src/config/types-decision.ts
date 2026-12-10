// Конфиг опционального слоя решений (Jev / System One).
/**
 * Провайдер System One: `opencode` — OpenCode Zen (тот же ключ, что у Console),
 * `typesafe` — upstream TypeSafe AI. Свой endpoint — через `decision.endpoint`.
 */
export type DecisionProvider = "opencode" | "typesafe";

/**
 * Настройки слоя решений. Само поле опционально: старые конфиги без
 * `decision` читаются как «выключено».
 */
export interface DecisionConfig {
  /** Мастер-выключатель: `false` — клиент не создаётся, сети нет. */
  enabled?: boolean;
  /** Провайдер решений; задаёт endpoint по умолчанию. */
  provider?: DecisionProvider;
  /**
   * Полный URL endpoint'а; пусто — endpoint провайдера по умолчанию
   * (см. `src/modules/decision/presets.ts`).
   */
  endpoint?: string;
  /** Bearer-ключ; при показе маскируется, если непустой. */
  apiKey?: string;
  /** Пин версии модели, напр. `jev-1.14`. */
  model?: string;
  /** Таймаут одного запроса, мс. */
  timeoutMs?: number;
  /** Порог confidence в процентах (0–100) для потребителей решений. */
  minConfidence?: number;
}
