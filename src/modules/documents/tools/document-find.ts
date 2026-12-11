/**
 * Тул `document_find`: поиск по индексу документов (W5, INV-D4/D5/D6). Кэш
 * читается для каталога; инвентарь каталога сверяется с кэшем (`reconcile`):
 * добавленные/изменённые/удалённые документы отражаются автоматически. Нет/пуст
 * кэш — полная сборка по инвентарю. Нечитаемый каталог — fail-open с диагностикой.
 * Пустой снимок не сохраняется, иначе каталог выглядел бы пустым навсегда.
 */
import { join, resolve } from "node:path";
import { t } from "../../../i18n/index";
import type { Logger } from "../../../logger/app-logger";
import type { ToolDefinition, ToolResult } from "../../../tools/types";
import { boundText, DEFAULT_DOC_LIMITS } from "../bound";
import { buildEntries, DocumentsCache, fingerprint, inventoryDir } from "../corpus";
import type { DocEntry } from "../corpus";
import {
  BACKGROUND_MIN_DOCS,
  getIndexJob,
  getIndexJobEntries,
  startIndexJob,
} from "../jobs";
import { reconcile } from "../reconcile";
import type { DocumentRegistry } from "../registry";
import { FIND_LIMIT, searchChunks, type SearchHit } from "../search";
import { causeOf, failResult, rejectResult } from "./run";

/** Одна строка выдачи: `rel:section (p.N) — сниппет`. */
function formatHits(hits: SearchHit[]): string {
  return hits
    .map((h) => {
      const where = h.section ? `${h.rel}:${h.section}` : h.rel;
      const page = h.page !== undefined ? ` (p.${h.page})` : "";
      return `- ${where}${page} — ${h.snippet}`;
    })
    .join("\n");
}

/** Имена документов с деградацией разбора (не больше пяти + счётчик остальных). */
function degradedNames(entries: DocEntry[]): string {
  const names = entries.filter((e) => e.degraded).map((e) => e.rel);
  if (names.length === 0) return "";
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} +${names.length - 5}` : shown;
}

/** Честная оговорка о документах без текстового слоя (пусто, если таких нет). */
function degradedNote(entries: DocEntry[]): string {
  const names = degradedNames(entries);
  return names ? `${t("documents.find_degraded", { files: names })}\n\n` : "";
}

/** Тул `document_find`: поиск по корпусу с ленивой сборкой/освежением индекса (INV-D5/D6). */
export function documentFindTool(registry: DocumentRegistry, logger?: Logger): ToolDefinition {
  return {
    name: "document_find",
    security: { caps: [{ fs: "read" }], pathArgs: ["dir"] },
    icon: "🔎",
    tags: ["document"],
    boundedOutput: true,
    cacheable: false,
    description: t("documents.find_desc"),
    parameters: {
      type: "object",
      properties: {
        dir: { type: "string", description: t("documents.dir_desc") },
        query: { type: "string", description: t("documents.query_desc") },
      },
      required: ["query"],
    },
    handler: async (ctx, args): Promise<ToolResult> => {
      try {
        const query = String(args.query ?? "").trim();
        if (!query) throw new Error(t("documents.query_required"));
        const dir = String(args.dir ?? ".").trim() || ".";
        const log = ctx.logger ?? logger;
        const root = resolve(ctx.baseDir, dir);
        const cache = new DocumentsCache(join(ctx.baseDir, ".mma"), { root, logger: log });
        const cached = cache.load();
        // Инвентарь каталога: добавленные/изменённые/удалённые видны без разбора.
        const inv = await inventoryDir(ctx.baseDir, dir, { registry, logger: log });
        // INV-D5: нечитаемый каталог — не «пусто», а честная ошибка с диагностикой.
        if (inv.error) return rejectResult(ctx, "document_find", inv.error, inv.error);
        const signature = fingerprint(inv.items);
        let entries: DocEntry[];
        let progressNote = "";
        if (!cached || cached.length === 0) {
          const job = getIndexJob(root);
          const partial = job ? (getIndexJobEntries(root) ?? []) : [];
          if (job?.status === "running") {
            // Индекс ещё строится: показываем прогресс, а не блокируем вызов.
            if (partial.length === 0) {
              return {
                success: true,
                output: boundText(
                  t("documents.index_running", {
                    done: String(job.processed),
                    total: String(job.total),
                  }),
                  DEFAULT_DOC_LIMITS,
                ),
              };
            }
            entries = partial;
            progressNote =
              t("documents.index_partial", {
                done: String(job.processed),
                total: String(job.total),
              }) + "\n\n";
          } else if (job?.status === "error") {
            return failResult(ctx, "document_find", job.error ?? "index job failed");
          } else if (partial.length > 0) {
            entries = partial;
          } else if (inv.items.length >= BACKGROUND_MIN_DOCS) {
            // Большой каталог: уходим в фон, чтобы не держать ход агента.
            const started = startIndexJob({
              baseDir: ctx.baseDir,
              dir,
              root,
              registry,
              logger: log,
              items: inv.items,
              signature,
            });
            return {
              success: true,
              output: boundText(
                t("documents.index_started", { total: String(started.total), dir }),
                DEFAULT_DOC_LIMITS,
              ),
            };
          } else {
            // Нет/пуст кэш и небольшая папка — синхронная сборка (INV-D5).
            entries = (
              await buildEntries(inv.items, { baseDir: ctx.baseDir, registry, logger: log })
            ).entries;
            if (entries.length > 0) cache.save(entries, signature);
          }
        } else {
          // Сверка с инвентарём: переиспользовать/пересобрать/удалить (INV-D4/D5).
          const rec = await reconcile(cached, inv.items, {
            baseDir: ctx.baseDir,
            registry,
            logger: log,
          });
          entries = rec.entries;
          // Пустой снимок не сохраняем: иначе каталог выглядит пустым навсегда.
          if (rec.changed > 0 && entries.length > 0) cache.save(entries, signature);
        }
        if (entries.length === 0) {
          return rejectResult(
            ctx,
            "document_find",
            "no documents indexed",
            boundText(t("documents.no_index", { dir }), DEFAULT_DOC_LIMITS),
          );
        }
        const hits = searchChunks(entries, query, FIND_LIMIT);
        const note = progressNote + degradedNote(entries);
        if (hits.length === 0) {
          return {
            success: true,
            output: boundText(note + t("documents.no_matches", { query }), DEFAULT_DOC_LIMITS),
          };
        }
        return { success: true, output: boundText(note + formatHits(hits), DEFAULT_DOC_LIMITS) };
      } catch (err) {
        return failResult(ctx, "document_find", causeOf(err));
      }
    },
  };
}
