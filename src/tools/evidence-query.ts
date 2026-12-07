/**
 * Тул запроса фактов по непрозрачному хендлу (Evidence Handle, волна 2).
 *
 * Тонкая обёртка над `EvidencePort`: никаких путей, ФС и обхода allowlist.
 * Enforcement чтения внутреннего стора объявлен капом `mem` (INV-9/10).
 */
import type { EvidenceFact } from "../core/api/evidence";
import { t } from "../i18n/index";
import type { ToolDefinition } from "./types";
import { wrapUntrusted } from "./web-content";

/** Кап model-facing вывода; рамка untrusted сохраняется целиком. */
const MAX_OUTPUT_CHARS = 3500;

/** Один факт: якорь, значение, валюта, исходный фрагмент, контекст, строка. */
function formatFact(fact: EvidenceFact): string {
  const currency = fact.currency ? ` ${fact.currency}` : "";
  const raw = fact.raw.replace(/\s+/g, " ").trim();
  const context = fact.context.replace(/\s+/g, " ").trim();
  return `${fact.anchor} ${fact.value}${currency} · raw: ${raw} · context: ${context} · line: ${fact.line}`;
}

/**
 * Подгоняем число фактов под кап целиком, а не обрезаем последнюю строку:
 * счётчик в заголовке обязан совпадать с числом показанных якорей, иначе модель
 * решает, что часть фактов «потерялась», и идёт перечитывать страницу в browser.
 */
function buildOutput(handle: string, facts: readonly EvidenceFact[]): { output: string; count: number } {
  for (let count = facts.length; count >= 0; count--) {
    const chosen = facts.slice(0, count);
    const body = t("tool.evidence_query.result", {
      count: String(chosen.length),
      facts: chosen.map(formatFact).join("\n"),
    });
    const output = wrapUntrusted(handle, body);
    if (output.length <= MAX_OUTPUT_CHARS) return { output, count: chosen.length };
  }
  return { output: wrapUntrusted(handle, ""), count: 0 };
}

export const evidenceQueryTool: ToolDefinition = {
  name: "evidence_query",
  security: { caps: [{ mem: true }] },
  icon: "🔎",
  description:
    "Answer a follow-up question from a page already fetched with web_fetch. " +
    "INPUT: web_fetch returned a handle + index, but the preview cut off the fact you need.\n" +
    "STEPS: 1) copy the opaque handle verbatim; 2) call evidence_query(handle, question); " +
    "3) cite the anchored fact.\n" +
    "WORKED EXAMPLE: «продавцы и цены» → evidence_query(handle, \"продавцы и цены\"). " +
    "Each fact carries a context window with the seller name next to the price, so answer " +
    "seller questions from it — do NOT open browser, curl or mcp__playwright__browser_evaluate " +
    "to re-read the rendered page.\n" +
    "OUTPUT: #e:N value CURRENCY · raw: … · context: … · line: N — an anchored fact, not a file offset.\n" +
    "BAD: read_file(tmp/web-pages/<session>/<hash>.txt, offset=16, limit=200) — paths and " +
    "offsets address lines, not facts. Never build a path from a handle or re-fetch the same URL.",
  tags: ["web", "research"],
  boundedOutput: true,
  parameters: {
    type: "object",
    properties: {
      handle: { type: "string", description: "Opaque handle from web_fetch (ev:web:...)" },
      question: { type: "string", description: "Question about the fetched page" },
      topK: { type: "integer", description: "Maximum number of price facts (default 10)" },
    },
    required: ["handle", "question"],
  },
  handler: async (ctx, args) => {
    const handle = String(args.handle ?? "");
    const question = String(args.question ?? "");
    const sessionId = ctx.sessionId ?? "";
    const port = ctx.evidence;
    // Чужой/истёкший хендл — честная ошибка, а не пустой «успех»: модель не
    // должна думать, что на странице нет цен, когда индекс недоступен.
    if (!port || !port.resolve(handle, sessionId)) {
      return {
        success: false,
        output: t("tool.evidence_query.unknown", { handle }),
        errorMeta: { code: "evidence_handle_unknown", retryable: false },
      };
    }
    const topK = typeof args.topK === "number" ? args.topK : undefined;
    const facts = port.query(handle, sessionId, question, topK);
    const { output, count } = buildOutput(handle, facts);
    return {
      success: true,
      output,
      display: t("tool.evidence_query.display", {
        handle,
        count: String(count),
      }),
      data: { handle, count },
    };
  },
};
