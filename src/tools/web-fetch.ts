/** Тул чтения URL в markdown (plain HTTP, без JS; SSRF-защита, cap вывода). */
import { createHash } from "node:crypto";
import { t } from "../i18n/index";
import type { EvidencePort } from "../core/api/evidence";
import type { ToolDefinition, ToolResult } from "./types";
import {
  BlockedRedirectError,
  fetchValidated,
  sanitizeUrl,
} from "../modules/security/network-validator";
import { logNetworkRequest, logSecurityBlock } from "../modules/security/audit-log";
import { getSessionSecurityConfig } from "../modules/security/session-isolation";
import { DEFAULT_SECURITY_CONFIG } from "../config/security";
import { MAX_PREVIEW_LINES } from "./preview";
import { extractReadableContent } from "./html-content";
import { httpError, networkError } from "./web-errors";
import { wrapUntrusted } from "./web-content";
import { saveWebPage } from "./web-page-store";
import { buildEvidenceEnvelope } from "./evidence-envelope";
import type { NetworkSecurityConfig } from "../config/types";

/** Максимум символов исходного текста, после которого страница считается длинной. */
const MAX_CHARS = 5000;

/** Параметры загрузки URL: конфиг сети, подмена fetch (тесты), сессия для аудита. */
export interface WebFetchOptions {
  securityConfig?: NetworkSecurityConfig;
  /** Точка подмены для тестов; по умолчанию глобальный `fetch`. */
  fetchImpl?: typeof fetch;
  sessionId?: string;
  /** Каталог сохранения полной страницы (тесты); по умолчанию configDir. */
  pageStoreDir?: string;
  /** Рабочая папка: артефакт внутри неё. Только для внутренних гейтов. */
  baseDir?: string;
  /** Индекс страницы; модель видит хендл, а не путь к сохранённому файлу. */
  evidence?: EvidencePort;
}

/**
 * Загрузка URL в текст (ядро тула, вынесено для тестируемости).
 */
export async function performWebFetch(
  url: string,
  opts: WebFetchOptions = {},
): Promise<ToolResult> {
  const { securityConfig, fetchImpl = fetch, sessionId, pageStoreDir, baseDir, evidence } = opts;
  // SSRF проверяет ToolExecutor (INV-10) до хендлера; каждый хоп редиректа
  // перевадидируется внутри fetchValidated.
  try {
    const { response: finalResponse, finalUrl } = await fetchValidated(
      url,
      securityConfig,
      { signal: AbortSignal.timeout(securityConfig?.requestTimeout || 15000) },
      fetchImpl,
    );
    if (!finalResponse.ok) {
      logNetworkRequest(sessionId, sanitizeUrl(finalUrl), false, `Status: ${finalResponse.status}`);
      return httpError(finalUrl, finalResponse.status, finalResponse.statusText);
    }
    const contentType = finalResponse.headers.get("content-type") || "";
    const text = await finalResponse.text();
    const isHtml = contentType.includes("html");
    const extracted = isHtml ? extractReadableContent(text) : null;
    const cleaned = extracted ? extracted.text : text;

    logNetworkRequest(sessionId, sanitizeUrl(finalUrl), true, `Status: ${finalResponse.status}`);

    // JS-шелл: много разметки, почти нет текста — не выдаём навигацию за
    // данные. distinct-сигнал (не success), чтобы модель ушла на browser.
    if (extracted?.shell) {
      return {
        success: false,
        output: t("tool.web_fetch_no_content", { url: sanitizeUrl(finalUrl) }),
        display: t("tool.web_fetch_result", {
          url: sanitizeUrl(url),
          chars: "0",
          lines: "0",
          truncated: "",
        }),
      };
    }

    const fullChars = cleaned.length;
    const fullLines = cleaned.split("\n").length;
    // Короткая подпись контента: отличает «другой URL, тот же текст» от
    // реального нового результата и видна в Trace/диагностике.
    const contentHash = createHash("sha256").update(cleaned).digest("hex").slice(0, 8);
    // Индекс строится по ПОЛНОМУ тексту до капа: модель запрашивает факты по
    // хендлу, а не дочитывает файл. Порт может отсутствовать (модуль выключен) —
    // тогда конверт честно сообщает degraded.
    const index = evidence?.ingest(finalUrl, cleaned, contentHash, sessionId ?? "") ?? null;
    // Полный текст сохраняется ДО капа для внутренних гейтов (hallucination/
    // critic). Путь остаётся в `data` и НЕ попадает в model-facing output.
    const isTruncated = cleaned.length > MAX_CHARS || fullLines > MAX_PREVIEW_LINES;
    const fullPath = isTruncated
      ? saveWebPage(cleaned, { contentHash, sessionId, dir: pageStoreDir, baseDir })
      : null;

    const content = buildEvidenceEnvelope({
      url: finalUrl,
      cleaned,
      index,
      fullLines,
      truncated: isTruncated,
    });
    const data: Record<string, unknown> = { contentHash };
    if (fullPath) {
      data.fullPath = fullPath;
      data.fullLines = fullLines;
    }
    return {
      success: true,
      // Содержимое страницы — недоверенные данные: рамка отделяет их от
      // инструкций (аудит §2.14).
      output: content ? wrapUntrusted(finalUrl, content) : t("file.empty_page"),
      display: t("tool.web_fetch_result", {
        url: sanitizeUrl(url),
        chars: String(fullChars),
        lines: String(fullLines),
        truncated: isTruncated ? t("file.truncated").trim() : "",
        hash: contentHash,
      }),
      data,
    };
  } catch (e: unknown) {
    if (e instanceof BlockedRedirectError) {
      logSecurityBlock(sessionId, "network_request", e.reason, sanitizeUrl(url));
      return { success: false, output: `[SECURITY BLOCKED] redirect: ${e.reason}` };
    }
    const message = e instanceof Error ? e.message : String(e);
    logNetworkRequest(sessionId, sanitizeUrl(url), false, `Error: ${message}`);
    return networkError(url, message);
  }
}

/** Тянет URL в markdown; JS-страницы вернут пустоту — для них тул browser. */
export const webFetchTool: ToolDefinition = {
  name: "web_fetch",
  security: { caps: [{ net: true }], urlArgs: ["url"] },
  icon: "⬇️",
  description:
    'Fetch a URL and convert its content to markdown. Use for reading documentation, APIs, web pages. This is a plain HTTP request without a browser engine — it does NOT run JavaScript, so JS-rendered single-page apps (weather sites, dashboards, modern SPAs) return empty or near-empty content; use the "browser" tool for those. The result gives an opaque handle and a fact index; ask follow-up questions with evidence_query(handle, question).',
  tags: ["web", "research"],
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "URL to fetch" },
    },
    required: ["url"],
  },
  handler: async (ctx, args) => {
    const url = String(args.url);
    const config = ctx.config || {};
    const securityConfig = ctx.sessionContext
      ? getSessionSecurityConfig(config, ctx.sessionContext).network
      : config.security?.network || DEFAULT_SECURITY_CONFIG.network;
    return performWebFetch(url, {
      securityConfig,
      sessionId: ctx.sessionId,
      baseDir: ctx.baseDir,
      evidence: ctx.evidence,
    });
  },
};
