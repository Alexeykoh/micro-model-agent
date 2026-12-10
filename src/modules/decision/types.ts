// Контракты слоя решений (System One: Jev / GPT-6 Luna Decision / Gemini Decision).
// Форма — официальная: `questions` это карта id → вопрос, у choice/score `criteria`.
export interface ChoiceQuestion {
  type: "choice";
  instructions?: string;
  /** label → описание варианта. */
  criteria: Record<string, string>;
}

export interface NoulQuestion {
  type: "noul";
  instructions?: string;
}

export interface ScoreQuestion {
  type: "score";
  instructions?: string;
  /** Уровни рубрики по порядку (0..n-1). */
  criteria: string[];
}

export type DecisionQuestion = ChoiceQuestion | NoulQuestion | ScoreQuestion;

export interface DecideRequest {
  state: string;
  /** id → вопрос; ответы придут под теми же id. */
  questions: Record<string, DecisionQuestion>;
}

/** Нормализованный ответ на один вопрос. */
export interface DecisionAnswer {
  id: string;
  type?: string;
  choice?: string;
  /** Вероятность для noul (0–1). */
  noul?: number;
  score?: number;
  confidence?: number;
  probabilities?: Record<string, number>;
  /** Для score: уровень → описание. */
  legend?: Record<string, string>;
}

export interface DecideResult {
  answers: Record<string, DecisionAnswer>;
  latencyMs: number;
}

/** Слой решений выключен: сетевой вызов не делается. */
export class DecisionDisabledError extends Error {
  constructor() {
    super("decision layer is disabled");
    this.name = "DecisionDisabledError";
  }
}

/** Слой включён, но вызов не удался (конфиг/HTTP/таймаут). */
export class DecisionResponseError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "DecisionResponseError";
  }
}

/** Итог пробы: успех/причина и длительность. */
export interface DecisionProbeResult {
  ok: boolean;
  latencyMs: number;
  model?: string;
  confidence?: number;
  error?: string;
}
