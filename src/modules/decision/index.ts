// Слой решений (System One: Jev): контракты, пресеты, клиент, проба.
export { decide, type DecideDeps } from "./client";
export { DECISION_ENDPOINTS, resolveDecisionEndpoint } from "./presets";
export { probeDecision } from "./probe";
export {
  DecisionDisabledError,
  DecisionResponseError,
  type ChoiceQuestion,
  type DecideRequest,
  type DecideResult,
  type DecisionAnswer,
  type DecisionProbeResult,
  type DecisionQuestion,
  type NoulQuestion,
  type ScoreQuestion,
} from "./types";
