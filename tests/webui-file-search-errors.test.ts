// Непокрытая веб-поверхность (INV-15 для JSON-роутов файлов): `/api/files` и
// `/api/search` обязаны различать «нет» и «не прочитали». Первое — 404, второе —
// 500 плюс одна типизированная запись `module_degraded`. Общий HTTP-харнесс
// гоняет настоящие хендлеры; подменяется только падающий вызов ФС (отказ диска
// иначе воспроизвести нельзя).
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Статические ESM-импорты захватывают функции ФС при загрузке, поэтому
// делегирующие обёртки ставим ДО импорта хендлеров и харнесса ниже. Глобальный
// `vi.mock` не используется: обёртки всегда зовут реальную реализацию,
// пока тест не поднял флаг.
const require = createRequire(import.meta.url);
const fsPromises = require("node:fs/promises") as typeof import("node:fs/promises");
const originalStat = fsPromises.stat;
const originalReadFile = fsPromises.readFile;
const originalReaddir = fsPromises.readdir;
let statFailure: NodeJS.ErrnoException | null = null;
let readFailure: NodeJS.ErrnoException | null = null;
let brokenListing = false;

function fsError(code: string): NodeJS.ErrnoException {
  const err = new Error("simulated read failure") as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

Object.defineProperty(fsPromises, "stat", {
  configurable: true,
  writable: true,
  value: (...args: Parameters<typeof originalStat>): ReturnType<typeof originalStat> => {
    if (statFailure) return Promise.reject(statFailure);
    return originalStat(...args);
  },
});
Object.defineProperty(fsPromises, "readFile", {
  configurable: true,
  writable: true,
  value: (...args: Parameters<typeof originalReadFile>): ReturnType<typeof originalReadFile> => {
    if (readFailure) return Promise.reject(readFailure);
    return originalReadFile(...args);
  },
});
Object.defineProperty(fsPromises, "readdir", {
  configurable: true,
  writable: true,
  value: (...args: Parameters<typeof originalReaddir>): ReturnType<typeof originalReaddir> => {
    if (brokenListing) {
      const listing = {
        sort: () => {
          throw fsError("EIO");
        },
      } as unknown as Awaited<ReturnType<typeof originalReaddir>>;
      return Promise.resolve(listing);
    }
    return originalReaddir(...args);
  },
});

const { createWebUiState } = await import("../src/modules/webui/state");
const { doFetch, withServer } = await import("./helpers/webui-server");

type LogFn = ReturnType<typeof vi.fn>;

const roots: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-file-search-errors-"));
  roots.push(dir);
  writeFileSync(join(dir, "note.txt"), "hello needle\n");
  return dir;
}

async function withRoutes(
  ws: string,
  logSilent: LogFn,
  check: (base: string) => Promise<void>,
): Promise<void> {
  const s = createWebUiState();
  s.workspace = ws;
  s.logger = { logSilent } as unknown as typeof s.logger;
  await withServer(s, check);
}

afterEach(() => {
  statFailure = null;
  readFailure = null;
  brokenListing = false;
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

afterAll(() => {
  Object.defineProperty(fsPromises, "stat", {
    configurable: true,
    writable: true,
    value: originalStat,
  });
  Object.defineProperty(fsPromises, "readFile", {
    configurable: true,
    writable: true,
    value: originalReadFile,
  });
  Object.defineProperty(fsPromises, "readdir", {
    configurable: true,
    writable: true,
    value: originalReaddir,
  });
});

describe("GET /api/files read failures", () => {
  it("answers 500 + typed log when the directory cannot be read", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    statFailure = fsError("EACCES");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/files?path=${encodeURIComponent("")}`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "read_failed" });
      expect(logSilent).toHaveBeenCalledTimes(1);
      expect(logSilent.mock.calls[0][2]).toMatchObject({
        source: "module:webui",
        operation: "webui.files.read",
        kind: "failed",
        cause: "read failed (EACCES)",
      });
    });
  });

  it("keeps 404 + no log for a genuinely missing directory", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    statFailure = fsError("ENOENT");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/files?path=${encodeURIComponent("")}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    });
    expect(logSilent).not.toHaveBeenCalled();
  });
});

describe("GET /api/search read failures", () => {
  it("answers 500 + typed log when traversal breaks (not empty success)", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    // Сломанный листинг больше не маскируется под пустой результат: обход
    // фиксирует отказ, а роут отдаёт 500 с типизированной записью.
    brokenListing = true;
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "search_failed" });
      expect(logSilent).toHaveBeenCalledTimes(1);
      expect(logSilent.mock.calls[0][2]).toMatchObject({
        source: "module:webui",
        operation: "webui.files.search",
        kind: "failed",
        cause: "search failed (EIO)",
      });
    });
  });

  it("answers 500 + typed log when stat of a file is denied", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    statFailure = fsError("EACCES");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "search_failed" });
      expect(logSilent).toHaveBeenCalledTimes(1);
      expect(logSilent.mock.calls[0][2]).toMatchObject({
        source: "module:webui",
        operation: "webui.files.search",
        kind: "failed",
        cause: "search failed (EACCES)",
      });
    });
  });

  it("answers 500 + typed log when reading a file fails with EIO", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    readFailure = fsError("EIO");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "search_failed" });
      expect(logSilent).toHaveBeenCalledTimes(1);
      expect(logSilent.mock.calls[0][2]).toMatchObject({
        source: "module:webui",
        operation: "webui.files.search",
        kind: "failed",
        cause: "search failed (EIO)",
      });
    });
  });

  it("tolerates a vanished file (ENOENT): honest 200 without degradation", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    statFailure = fsError("ENOENT");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=note`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { results: { path: string }[]; readErrors: number };
      expect(body.results).toContainEqual({ kind: "path", path: "note.txt" });
      expect(body.readErrors).toBe(0);
    });
    expect(logSilent).not.toHaveBeenCalled();
  });

  it("tolerates ENOENT from readFile: no matches is not a failure", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    readFailure = fsError("ENOENT");
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { results: unknown[]; readErrors: number };
      expect(body.results).toEqual([]);
      expect(body.readErrors).toBe(0);
    });
    expect(logSilent).not.toHaveBeenCalled();
  });

  it("still returns a real result when nothing is failing", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        results: { path: string }[];
        readErrors: number;
        readErrorCode?: string;
      };
      expect(body.results.map((r) => r.path)).toContain("note.txt");
      expect(body.readErrors).toBe(0);
      expect(body.readErrorCode).toBeUndefined();
      expect(logSilent).not.toHaveBeenCalled();
    });
  });
});
