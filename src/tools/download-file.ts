/** Тул скачивания URL в файл (байты, SSRF-защита, cap размера). */
import { writeFileSync, mkdirSync } from "fs";
import { dirname, resolve } from "path";
import { t } from "../i18n/index";
import type { ToolDefinition } from "./types";
import {
  BlockedRedirectError,
  fetchValidated,
  sanitizeUrl,
} from "../modules/security/network-validator";
import { logNetworkRequest, logFileWrite, logSecurityBlock } from "../modules/security/audit-log";
import { getSessionSecurityConfig } from "../modules/security/session-isolation";
import { DEFAULT_SECURITY_CONFIG } from "../config/security";
import { safeResolvePath } from "./path-utils";
import { recheckWrite } from "./path-guards";
import { httpError, networkError } from "./web-errors";

/** Дефолтный cap скачивания (байты). Чанковые ответы без content-length
 * проверяются после чтения тела. */
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

/** Качает бинарник в файл; возвращает путь/размер/тип. Параметры: url, path, max_bytes. */
export const downloadFileTool: ToolDefinition = {
  name: "download_file",
  security: { caps: [{ fs: "write" }, { net: true }], pathArgs: ["path"], urlArgs: ["url"] },
  icon: "⬇️",
  description:
    "Download a file (image, archive, binary, font, etc.) from a URL and save it to disk. Returns only the path, size and content type — read the saved file with read_file/attach_image afterwards. Use this for binary files; web_fetch/web_browse return text only and cannot save bytes.",
  tags: ["web", "research"],
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "URL to download" },
      path: {
        type: "string",
        description: "Destination path (relative to the working directory)",
      },
      max_bytes: {
        type: "number",
        description: "Optional size cap in bytes (default 100 MB)",
      },
    },
    required: ["url", "path"],
  },
  handler: async (ctx, args) => {
    const url = String(args.url || "").trim();
    const path = String(args.path || "").trim();
    if (!url || !path) {
      return { success: false, output: t("tool.invalid_params") };
    }

    // Сеть (SSRF) и путь (скоуп/защищённые) проверяет ToolExecutor (INV-10).
    const resolved = safeResolvePath(ctx.baseDir, path);

    // Онбординг-allowlist записи — отдельный механизм, не enforcement путей.
    if (ctx.writePathAllowlist) {
      const ok = ctx.writePathAllowlist.some(
        (p) => resolve(p).toLowerCase() === resolve(resolved).toLowerCase(),
      );
      if (!ok) {
        return {
          success: false,
          output: t("file.path_not_allowed", {
            path: `${path} — ${t("onboarding.write_restricted")}`,
          }),
        };
      }
    }

    const securityConfig = ctx.sessionContext
      ? getSessionSecurityConfig(ctx.config, ctx.sessionContext).network
      : ctx.config.security?.network || DEFAULT_SECURITY_CONFIG.network;
    const maxBytes =
      Number(args.max_bytes) > 0
        ? Math.min(Number(args.max_bytes), MAX_DOWNLOAD_BYTES)
        : MAX_DOWNLOAD_BYTES;

    try {
      // Редиректы перевадидируются (SSRF) внутри хелпера.
      const { response } = await fetchValidated(url, securityConfig, {
        signal: AbortSignal.timeout(securityConfig?.requestTimeout || 15000),
      });
      if (!response.ok) {
        logNetworkRequest(ctx.sessionId, sanitizeUrl(url), false, `Status: ${response.status}`);
        return httpError(url, response.status, response.statusText);
      }

      const contentLength = Number(response.headers.get("content-length") || "0");
      if (contentLength > maxBytes) {
        logNetworkRequest(ctx.sessionId, sanitizeUrl(url), false, `Too large: ${contentLength}`);
        return {
          success: false,
          output: t("tool.download_too_large", { max: String(maxBytes) }),
        };
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > maxBytes) {
        logNetworkRequest(
          ctx.sessionId,
          sanitizeUrl(url),
          false,
          `Too large: ${buffer.byteLength}`,
        );
        return {
          success: false,
          output: t("tool.download_too_large", { max: String(maxBytes) }),
        };
      }

      // TOCTOU: между enforcement и записью путь/родитель могли стать
      // симлинком наружу — политику повторяем прямо перед mkdir/write.
      const unsafe = recheckWrite(resolved, ctx);
      if (unsafe) return unsafe;
      try {
        mkdirSync(dirname(resolved), { recursive: true });
        writeFileSync(resolved, buffer);
      } catch (e) {
        // Ошибка записи — не сетевая: сеть уже успела, виноват диск/права.
        const message = e instanceof Error ? e.message : String(e);
        logFileWrite(ctx.sessionId, resolved, false, message);
        return {
          success: false,
          output: t("tool.download_write_failed", { message }),
          errorMeta: { code: "fs_write_failed", retryable: false },
        };
      }

      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || "unknown";

      logNetworkRequest(ctx.sessionId, sanitizeUrl(url), true, `Status: ${response.status}`);
      logFileWrite(ctx.sessionId, resolved, true, `Downloaded ${buffer.byteLength} bytes`);

      return {
        success: true,
        output: t("tool.downloaded", {
          url: sanitizeUrl(url),
          path: resolved,
          size: String(buffer.byteLength),
          type: contentType,
        }),
      };
    } catch (e: unknown) {
      if (e instanceof BlockedRedirectError) {
        logSecurityBlock(ctx.sessionId, "network_request", e.reason, sanitizeUrl(url));
        return { success: false, output: `[SECURITY BLOCKED] redirect: ${e.reason}` };
      }
      const message = e instanceof Error ? e.message : String(e);
      logNetworkRequest(ctx.sessionId, sanitizeUrl(url), false, `Error: ${message}`);
      return networkError(url, message);
    }
  },
};
