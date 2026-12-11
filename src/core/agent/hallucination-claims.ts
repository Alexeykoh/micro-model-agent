// Детерминированные проверки заявлений финального ответа (без LLM) — вынесено
// из `hallucination-gate.ts` (правило ≤300). Каждый класс — свой bounded-бюджет
// перепроверок (fail-open), чтобы съеденный бюджет одной проверки не экранировал
// другую ложь в том же ответе.
import { t } from "../../i18n/index";
import { visibleFileContent } from "../../modules/security/data-policy/file-content";
import {
  checkSuccessClaim as detectSuccessClaim,
  type ClaimContradiction,
} from "../../core/hallucination/success-claim";
import {
  checkArtifactClaims,
  checkUnverifiedOutput,
} from "../../core/hallucination/artifact-claim";
import { checkWebClaims } from "../../core/hallucination/web-claims";
import { checkClaimedFileCreation } from "../../core/hallucination/file-creation-claim";
import { readWebPage } from "../../tools/web-page-store";
import { wrapUntrusted } from "../../tools/web-content";
import { recallToolResultData } from "../context/tool-result-data";
import { MAX_CLAIM_CHECK_RETRIES } from "./constants";
import { announceRetract, claimRetractInfo } from "./draft-retract";
import type { HallucinationGateDeps, HallucinationVerdict } from "./hallucination-gate";

/**
 * Свежие выводы тулов для проверки заявлений: сообщения role:"tool" ТЕКУЩЕГО
 * хода (последние 10; текст урезан — чекер режет повторно).
 *
 * Evidence привязано к ходу: `write_file` прошлого хода не должен
 * «удерживать» заявление о файле в этом ходе, а упавший тул прошлого хода —
 * триггерить ложный retry (§1.12 аудита).
 */
export function lastToolEvidence(
  deps: HallucinationGateDeps,
): Array<{ name?: string; ok?: boolean; text: string }> {
  const fromSeq = deps.state?.criticHistoryMark ?? 0;
  const seqOf = (m: object): number =>
    (deps.contextManager as { seqOf?: (msg: object) => number }).seqOf?.(m) ?? 0;
  let history: Array<{
    role: string;
    name?: string;
    content?: unknown;
    success?: boolean;
    tool_call_id?: string;
    arguments?: Record<string, unknown>;
  }>;
  try {
    history = deps.contextManager.getActiveHistory() ?? [];
  } catch (e) {
    // INV-15: пустое evidence — это «тул не сработал» (жёсткая проверка), а не
    // «читать нечего»: без записи claim проверяется мягче, чем проверено.
    deps.onDiagnostic?.({
      source: "core",
      operation: "hallucination.evidence",
      kind: "degraded",
      cause: e instanceof Error ? e.message : String(e),
      recoverable: true,
    });
    return [];
  }
  return (
    history
      .filter((m) => m.role === "tool")
      // Только ход, начавшийся после `criticHistoryMark` (маркер из beginTurn).
      .filter((m) => (fromSeq > 0 ? seqOf(m) >= fromSeq : true))
      .slice(-10)
      .map((m) => {
        const text =
          typeof m.content === "string"
            ? visibleFileContent(m.content)
            : (JSON.stringify(m.content) ?? "");
        // web_fetch отдаёт модели превью; полный текст лежит в артефакте.
        // Дочитываем его ТОЛЬКО во внутреннюю улику (fail-open при ошибке).
        const fullPath = recallToolResultData(m.tool_call_id, deps.sessionId)?.fullPath;
        const full = deps.baseDir && fullPath ? readWebPage(fullPath, deps.baseDir) : null;
        // INV-15: недочитанный артефакт — деградация, а не «проверено». Без
        // следа отказ неотличим от страницы без нужной суммы (ложный retract).
        if (fullPath && !full) {
          deps.onDiagnostic?.({
            source: "core",
            operation: "hallucination.web_page",
            kind: "degraded",
            cause: `saved web page unavailable: ${fullPath}`,
            recoverable: true,
          });
        }
        const url = typeof m.arguments?.url === "string" ? m.arguments.url : "saved-page";
        return {
          name: m.name,
          ok: m.success,
          text: full ? `${text}\n${wrapUntrusted(url, full)}` : text,
        };
      })
      .filter((m) => m.text.trim().length > 0)
  );
}

/**
 * Отклонённый черновик уже отстримлен в ленту: уведомляем потребителей
 * (`retract`), чтобы убрать его до переответа. Плюс пишем `claim_retry` в сессию.
 */
export function retractDraft(deps: HallucinationGateDeps, kind: string, reason: string): void {
  announceRetract(deps.onMeta, claimRetractInfo(reason, kind, deps.state.iteration), deps.slog);
  deps.slog?.logClaimRetry({ kind, reason, iteration: deps.state.iteration });
}

/**
 * Общий инжект claim-повтора: фиксирует отклонённый ответ, дописывает причину
 * как `<system-summary>` и просит цикл о следующем ходе.
 */
function retryClaim(
  deps: HallucinationGateDeps,
  textContent: string | undefined,
  reason: string,
  logLine: string,
  kind: string,
): HallucinationVerdict {
  const { state, logger } = deps;
  state.iterHallucinationRetry = true;
  // Переответ пересказывает выполненную задачу и естественно повторяется —
  // бюджет халлюцинаций на его форму не жжём.
  state.suppressRepetitionRetry = true;
  logger.diagnostic("warn", logLine);
  retractDraft(deps, kind, reason);
  if (textContent) {
    deps.contextManager.addMessage({ role: "assistant", content: textContent });
  }
  deps.contextManager.addMessage({
    role: "user",
    content: `<system-summary>${reason} Original task: "${deps.input}".</system-summary>`,
  });
  return { action: "retry" };
}

/**
 * Детерминированные проверки заявлений против улик (без LLM): success-claim
 * плюс заземление артефактов и провенанс вывода. Возвращает первый вердикт
 * retry или null.
 */
export function checkClaims(
  deps: HallucinationGateDeps,
  textContent: string | undefined,
): HallucinationVerdict | null {
  const { state } = deps;
  const text = textContent ?? "";
  const evidence = lastToolEvidence(deps);
  const classes: Array<{
    remaining: number;
    bump: () => void;
    detect: () => (ClaimContradiction & { path?: string }) | null;
    reason: (c: ClaimContradiction & { path?: string }) => string;
    log: string;
    kind: string;
  }> = [
    {
      remaining: MAX_CLAIM_CHECK_RETRIES - state.claimCheckRetries,
      bump: () => state.claimCheckRetries++,
      detect: () => detectSuccessClaim(text, evidence),
      reason: (c) => t("hall.claim_contradiction", { tool: c.tool, snippet: c.snippet }),
      log: "Success-claim contradiction",
      kind: "success",
    },
    {
      remaining: deps.artifacts?.length ? MAX_CLAIM_CHECK_RETRIES - state.artifactClaimRetries : 0,
      bump: () => state.artifactClaimRetries++,
      detect: () => checkArtifactClaims(text, deps.artifacts ?? []),
      reason: (c) => t("hall.claim_artifact", { path: c.path ?? "", detail: c.snippet }),
      log: "Artifact-claim contradiction",
      kind: "artifact",
    },
    {
      remaining: MAX_CLAIM_CHECK_RETRIES - state.outputClaimRetries,
      bump: () => state.outputClaimRetries++,
      detect: () => checkUnverifiedOutput(text, evidence),
      reason: (c) => t("hall.claim_output_unverified", { detail: c.snippet }),
      log: "Unverified output",
      kind: "output",
    },
    {
      remaining: MAX_CLAIM_CHECK_RETRIES - state.webClaimRetries,
      bump: () => state.webClaimRetries++,
      detect: () => checkWebClaims(text, evidence),
      reason: (c) => t("hall.claim_web_unverified", { detail: c.snippet }),
      log: "Unverified web figures",
      kind: "web",
    },
    {
      remaining: MAX_CLAIM_CHECK_RETRIES - state.fileCreationRetries,
      bump: () => state.fileCreationRetries++,
      detect: () => checkClaimedFileCreation(text, evidence, deps.input),
      reason: (c) => t("hall.claim_file_not_created", { detail: c.snippet }),
      log: "Claimed file creation without a write",
      kind: "file",
    },
  ];
  for (const cls of classes) {
    if (cls.remaining <= 0) continue;
    const contradiction = cls.detect();
    if (!contradiction) continue;
    cls.bump();
    return retryClaim(
      deps,
      textContent,
      cls.reason(contradiction),
      `${cls.log}: ${contradiction.snippet}`,
      cls.kind,
    );
  }
  return null;
}
