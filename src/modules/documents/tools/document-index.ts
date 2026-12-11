/**
 * Тул `document_index`: пересобрать индекс каталога документов (W5, INV-D4/D5/D6).
 * Тонкая обёртка над `indexDir` + `DocumentsCache`: обойти, сохранить, вернуть
 * ограниченную сводку. Нечитаемый каталог — fail-open с диагностикой `module:documents`
 * и честным сообщением; прочая ошибка — fail-open с причиной.
 */
import { join, resolve } from "node:path";
import { t } from "../../../i18n/index";
import type { Logger } from "../../../logger/app-logger";
import type { ToolDefinition, ToolResult } from "../../../tools/types";
import { boundText, DEFAULT_DOC_LIMITS } from "../bound";
import {
  DocumentsCache,
  fingerprint,
  indexDir,
  inventoryDir,
  MAX_DOCUMENTS,
  MAX_TOTAL_CHUNKS,
} from "../corpus";
import { cancelIndexJob, getIndexJob, startIndexJob } from "../jobs";
import type { DocumentRegistry } from "../registry";
import { causeOf, failResult, rejectResult } from "./run";

/** Тул `document_index`: пересборка индекса корпуса в каталоге (INV-D5/D6). */
export function documentIndexTool(registry: DocumentRegistry, logger?: Logger): ToolDefinition {
  return {
    name: "document_index",
    security: { caps: [{ fs: "read" }], pathArgs: ["dir"] },
    icon: "🗂️",
    tags: ["document"],
    boundedOutput: true,
    cacheable: false,
    description: t("documents.index_desc"),
    parameters: {
      type: "object",
      properties: {
        dir: { type: "string", description: t("documents.dir_desc") },
        action: {
          type: "string",
          enum: ["start", "status", "cancel"],
          description: t("documents.index_action_desc"),
        },
        background: { type: "boolean", description: t("documents.index_background_desc") },
      },
      required: [],
    },
    handler: async (ctx, args): Promise<ToolResult> => {
      try {
        const dir = String(args.dir ?? ".").trim() || ".";
        const action = String(args.action ?? "start");
        const root = resolve(ctx.baseDir, dir);
        const log = ctx.logger ?? logger;
        if (action === "status") {
          const job = getIndexJob(root);
          const output = job
            ? t("documents.index_status", {
                status: t(`documents.index_state_${job.status}`),
                done: String(job.processed),
                total: String(job.total),
                chunks: String(job.chunks),
              })
            : t("documents.index_no_job", { dir });
          return { success: true, output: boundText(output, DEFAULT_DOC_LIMITS) };
        }
        if (action === "cancel") {
          const cancelled = cancelIndexJob(root);
          return {
            success: true,
            output: boundText(
              cancelled
                ? t("documents.index_cancelled", { dir })
                : t("documents.index_no_job", { dir }),
              DEFAULT_DOC_LIMITS,
            ),
          };
        }
        if (args.background === true) {
          const inv = await inventoryDir(ctx.baseDir, dir, { registry, logger: log });
          if (inv.error) return rejectResult(ctx, "document_index", inv.error, inv.error);
          const job = startIndexJob({
            baseDir: ctx.baseDir,
            dir,
            root,
            registry,
            logger: log,
            items: inv.items,
            signature: fingerprint(inv.items),
          });
          return {
            success: true,
            output: boundText(
              t("documents.index_started", { total: String(job.total), dir }),
              DEFAULT_DOC_LIMITS,
            ),
          };
        }
        const res = await indexDir({ baseDir: ctx.baseDir, dir, registry, logger: log });
        // INV-D5: нечитаемый каталог — не «пусто», а честная ошибка с диагностикой.
        if (res.error) return rejectResult(ctx, "document_index", res.error, res.error);
        // Пустой индекс не сохраняем: иначе `document_find` не увидит позже
        // добавленные документы (протухший пустой кэш лучше не писать).
        if (res.entries.length > 0) {
          new DocumentsCache(join(ctx.baseDir, ".mma"), { root: resolve(ctx.baseDir, dir), logger: log }).save(
            res.entries,
            res.signature,
          );
        }
        const chunks = res.entries.reduce((n, e) => n + e.chunks.length, 0);
        let output = t("documents.index_summary", {
          documents: res.entries.length,
          chunks,
          skipped: res.skipped,
        });
        const degraded = res.entries.filter((e) => e.degraded).map((e) => e.rel);
        if (degraded.length > 0) {
          const shown = degraded.slice(0, 5).join(", ");
          const names = degraded.length > 5 ? `${shown} +${degraded.length - 5}` : shown;
          output += "\n" + t("documents.index_degraded", { files: names });
        }
        if (res.truncated) {
          output +=
            "\n" +
            (res.truncatedBy === "chunks"
              ? t("documents.index_truncated_chunks", { max: MAX_TOTAL_CHUNKS })
              : t("documents.index_truncated", { max: MAX_DOCUMENTS }));
        }
        return { success: true, output: boundText(output, DEFAULT_DOC_LIMITS) };
      } catch (err) {
        return failResult(ctx, "document_index", causeOf(err));
      }
    },
  };
}
