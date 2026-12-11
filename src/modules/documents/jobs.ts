/**
 * Фоновые задачи индексации корпуса (W5, INV-D4/D5): большой каталог собирается
 * вне вызова тула, прогресс и отмена видны через `document_index`, а частичный
 * индекс честно помечается в `document_find`. Состояние живёт в памяти процесса;
 * на диск пишется обычный `documents-cache.json`.
 */
import { join } from "node:path";
import type { Logger } from "../../logger/app-logger";
import {
  buildEntries,
  DocumentsCache,
  type DocEntry,
  type InventoryItem,
} from "./corpus";
import type { DocumentRegistry } from "./registry";

/** С какого числа документов первый `document_find` уходит в фон. */
export const BACKGROUND_MIN_DOCS = 50;

/** Как часто сохранять частичный индекс (в документах). */
const SAVE_EVERY = 10;

/** Сколько завершённая задача (с chunks) живёт в памяти процесса. */
export const DOC_JOB_TTL_MS = 10 * 60_000;

/** Потолок реестра задач: сверх него вытесняются самые старые завершённые. */
export const DOC_JOB_MAX = 8;

export type IndexJobStatus = "running" | "done" | "error" | "cancelled";

/** Публичное состояние задачи (без внутренних полей). */
export interface IndexJobView {
  root: string;
  dir: string;
  status: IndexJobStatus;
  total: number;
  processed: number;
  chunks: number;
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

interface IndexJob extends IndexJobView {
  controller: AbortController;
  entries: DocEntry[];
  promise: Promise<void>;
}

const jobs = new Map<string, IndexJob>();

/**
 * Вытесняет завершённые задачи: сначала протухшие по TTL, затем самый старый
 * (по `finishedAt`) сверх `DOC_JOB_MAX`. Идущие задачи не трогаются.
 */
export function sweepIndexJobs(now: number = Date.now()): void {
  const finished: IndexJob[] = [];
  for (const [root, job] of jobs) {
    if (job.status === "running") continue;
    if (now - (job.finishedAt ?? job.startedAt) >= DOC_JOB_TTL_MS) jobs.delete(root);
    else finished.push(job);
  }
  if (finished.length <= DOC_JOB_MAX) return;
  finished.sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt));
  for (const job of finished.slice(0, finished.length - DOC_JOB_MAX)) jobs.delete(job.root);
}

/** Снимок состояния без внутренних полей. */
function view(job: IndexJob): IndexJobView {
  return {
    root: job.root,
    dir: job.dir,
    status: job.status,
    total: job.total,
    processed: job.processed,
    chunks: job.chunks,
    startedAt: job.startedAt,
    ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  };
}

/** Опции запуска фоновой индексации. */
export interface StartIndexJobOptions {
  baseDir: string;
  dir: string;
  root: string;
  registry: DocumentRegistry;
  logger: Logger;
  items: InventoryItem[];
  signature: string;
}

/**
 * Запускает (или возвращает уже идущую) фоновую сборку индекса и сразу отдаёт
 * состояние. Ошибка разбора отдельного файла не роняет job — это пропуск.
 */
export function startIndexJob(opts: StartIndexJobOptions): IndexJobView {
  sweepIndexJobs();
  const running = jobs.get(opts.root);
  if (running?.status === "running") return view(running);

  const job: IndexJob = {
    root: opts.root,
    dir: opts.dir,
    status: "running",
    total: opts.items.length,
    processed: 0,
    chunks: 0,
    startedAt: Date.now(),
    controller: new AbortController(),
    entries: [],
    promise: Promise.resolve(),
  };
  jobs.set(opts.root, job);
  const cache = new DocumentsCache(join(opts.baseDir, ".mma"), { root: opts.root, logger: opts.logger });
  const savePartial = (): void => {
    if (job.entries.length > 0) cache.save(job.entries, opts.signature);
  };

  job.promise = (async () => {
    try {
      const built = await buildEntries(opts.items, {
        baseDir: opts.baseDir,
        registry: opts.registry,
        logger: opts.logger,
        signal: job.controller.signal,
        onEntry: (entry, done) => {
          job.entries.push(entry);
          job.processed = done;
          job.chunks += entry.chunks.length;
          if (done % SAVE_EVERY === 0) {
            savePartial();
            opts.logger.info("documents: index progress", {
              processed: done,
              total: opts.items.length,
              chunks: job.chunks,
            });
          }
        },
      });
      job.status = built.aborted || job.controller.signal.aborted ? "cancelled" : "done";
      savePartial();
    } catch (err) {
      job.status = "error";
      job.error = err instanceof Error ? err.message : String(err);
    } finally {
      job.finishedAt = Date.now();
      opts.logger.info("documents: index job finished", { ...view(job) });
    }
  })();

  opts.logger.info("documents: index job started", { ...view(job) });
  return view(job);
}

/** Текущее состояние задачи для корня (или `undefined`). */
export function getIndexJob(root: string): IndexJobView | undefined {
  sweepIndexJobs();
  const job = jobs.get(root);
  return job ? view(job) : undefined;
}

/** Частично собранные записи идущей/завершённой задачи. */
export function getIndexJobEntries(root: string): DocEntry[] | undefined {
  sweepIndexJobs();
  return jobs.get(root)?.entries;
}

/** Отменяет задачу; `false`, если задачи нет или она уже завершена. */
export function cancelIndexJob(root: string): boolean {
  sweepIndexJobs();
  const job = jobs.get(root);
  if (!job || job.status !== "running") return false;
  job.controller.abort();
  return true;
}

/** Ждёт завершения задачи (для тестов и teardown). */
export function waitIndexJob(root: string): Promise<void> | undefined {
  return jobs.get(root)?.promise;
}

/** Teardown: отменить идущие задачи и очистить реестр (граница модуля). */
export function teardownIndexJobs(): void {
  for (const job of jobs.values()) {
    if (job.status === "running") job.controller.abort();
  }
  jobs.clear();
}
