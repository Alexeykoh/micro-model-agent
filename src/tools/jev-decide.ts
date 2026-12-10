/**
 * Тул типизированных решений через слой Jev (System One). Экспериментальный.
 *
 * Возвращает КОРОТКИЙ typed-ответ, а не сырой JSON: полный JSON обрезается
 * лимитом tool-output, и агент вынужден был читать его из файла (см. задачу
 * `HP2H89`). Виден в схеме только при `decision.enabled=true` (см. `when`).
 */
import type { ToolDefinition, ToolResult } from "./types";
import {
  decide,
  DecisionDisabledError,
  DecisionResponseError,
  type DecisionQuestion,
} from "../modules/decision";

const MAX_STATE_CHARS = 8000;
const MAX_QUESTIONS = 8;
const MAX_OUTPUT_CHARS = 2000;
const DISABLED_HINT = "Enable Settings → Agent → Decisions (experimental), set provider/model, then press Check.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Разбирает карту вопросов; строка — причина отказа. */
function parseQuestions(raw: unknown): Record<string, DecisionQuestion> | string {
  if (!isRecord(raw) || Object.keys(raw).length === 0) {
    return "questions must be a non-empty object: { id: { type, instructions?, criteria? } }";
  }
  const ids = Object.keys(raw);
  if (ids.length > MAX_QUESTIONS) return `too many questions (max ${MAX_QUESTIONS})`;

  const out: Record<string, DecisionQuestion> = {};
  for (const id of ids) {
    const q = raw[id];
    if (!isRecord(q)) return `question "${id}" must be an object`;
    const type = text(q.type);
    const instructions = text(q.instructions) || undefined;
    if (type === "noul") {
      out[id] = { type, instructions };
      continue;
    }
    if (type === "choice") {
      if (!isRecord(q.criteria) || Object.keys(q.criteria).length < 2) {
        return `choice "${id}" needs criteria as { label: description } with at least 2 options`;
      }
      const criteria: Record<string, string> = {};
      for (const [label, description] of Object.entries(q.criteria)) {
        criteria[label] = text(description) || label;
      }
      out[id] = { type, instructions, criteria };
      continue;
    }
    if (type === "score") {
      if (!Array.isArray(q.criteria) || q.criteria.length < 2) {
        return `score "${id}" needs criteria as an ordered array of at least 2 levels`;
      }
      const criteria = q.criteria.map((level) => text(level)).filter(Boolean);
      if (criteria.length < 2) return `score "${id}" needs at least 2 non-empty levels`;
      out[id] = { type, instructions, criteria };
      continue;
    }
    return `question "${id}" has unsupported type "${type}" (use choice|noul|score)`;
  }
  return out;
}

function fixed(value: number | undefined): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : undefined;
}

/** Компактный typed-ответ: по строке на вопрос, без JSON. */
function formatAnswers(result: Awaited<ReturnType<typeof decide>>): string {
  const lines: string[] = [];
  for (const [id, answer] of Object.entries(result.answers)) {
    if (answer.choice !== undefined) {
      const confidence = fixed(answer.confidence);
      lines.push(`${id}: ${answer.choice}${confidence ? ` (confidence ${confidence})` : ""}`);
      continue;
    }
    if (answer.noul !== undefined) {
      lines.push(`${id}: ${fixed(answer.noul)}`);
      continue;
    }
    if (answer.score !== undefined) {
      const confidence = fixed(answer.confidence);
      const level =
        answer.legend?.[String(Math.round(answer.score))] ??
        answer.legend?.[String(Math.floor(answer.score))];
      lines.push(
        `${id}: ${fixed(answer.score)}${level ? ` — ${level}` : ""}${confidence ? ` (confidence ${confidence})` : ""}`,
      );
      continue;
    }
    lines.push(`${id}: (no value)`);
  }
  return lines.join("\n");
}

function failure(code: string, output: string, hint = DISABLED_HINT): ToolResult {
  return { success: false, output, errorMeta: { code, retryable: false, hint } };
}

export const jevDecideTool: ToolDefinition = {
  name: "jev_decide",
  icon: "⚖",
  description: [
    "[experimental] Typed decisions via Jev / System One: one request answers up to 8",
    "questions about the same state. Use it for classification (choice), yes/no",
    "probabilities (noul) or rubric scores (score) instead of asking a chat model to",
    "produce JSON. Returns a compact answer per question; do not expect prose.",
    "Experimental: the shape and availability may change.",
  ].join(" "),
  tags: ["decision"],
  // Enabled only when the layer is on; then it stays in the default schema.
  alwaysOn: true,
  boundedOutput: true,
  when: (ctx) => ctx.config.decision?.enabled === true,
  timeoutMs: (ctx) => Math.max(10_000, (ctx.config.decision?.timeoutMs ?? 8000) + 2000),
  security: { caps: [{ net: true }] },
  parameters: {
    type: "object",
    properties: {
      state: {
        type: "string",
        description: "Text/record to evaluate (up to 8000 chars). All questions see it.",
      },
      questions: {
        type: "object",
        description:
          "Map id → question. choice: {type, instructions, criteria:{label:description}}; " +
          "noul: {type, instructions}; score: {type, instructions, criteria:[levels]}.",
        additionalProperties: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["choice", "noul", "score"] },
            instructions: { type: "string" },
            criteria: {
              description: "choice: object label→description; score: ordered array of levels",
            },
          },
          required: ["type"],
        },
      },
    },
    required: ["state", "questions"],
  },
  handler: async (ctx, args) => {
    if (ctx.config.decision?.enabled !== true) {
      return failure("decision_disabled", `decision layer is disabled. ${DISABLED_HINT}`);
    }
    const state = text(args.state);
    if (!state) return { success: false, output: "state must be a non-empty string" };
    if (state.length > MAX_STATE_CHARS) {
      return { success: false, output: `state is too long (max ${MAX_STATE_CHARS} chars)` };
    }
    const questions = parseQuestions(args.questions);
    if (typeof questions === "string") return { success: false, output: questions };

    try {
      const result = await decide(ctx.config, { state, questions });
      const header = `system one · ${ctx.config.decision?.model ?? "model"} · ${result.latencyMs} ms`;
      const output = `${header}\n${formatAnswers(result)}`.slice(0, MAX_OUTPUT_CHARS);
      return {
        success: true,
        output,
        data: {
          model: ctx.config.decision?.model,
          latencyMs: result.latencyMs,
          answers: result.answers,
        },
      };
    } catch (err) {
      if (err instanceof DecisionDisabledError) {
        return failure("decision_disabled", `decision layer is disabled. ${DISABLED_HINT}`);
      }
      if (err instanceof DecisionResponseError) {
        const reason = err.detail ? `${err.message}: ${err.detail}` : err.message;
        return failure(
          "decision_request",
          `decision request failed: ${reason}`,
          "Check endpoint, model and API key in Settings → Agent → Decisions, then press Check.",
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      return failure("decision_request", `decision request failed: ${message}`);
    }
  },
};
