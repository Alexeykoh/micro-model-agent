// Uncovered web surface: INV-15 for the JSON file routes. `/api/files` and
// `/api/search` must distinguish "missing" from "read failed": the former is
// 404, the latter is 500 plus one typed `module_degraded` log record. The
// shared HTTP harness drives the real handlers; only the fs call that fails
// is injected (a portable disk failure is not otherwise reproducible).
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Static ESM imports capture builtin functions at load time, so install the
// delegating wrappers BEFORE importing the handlers/harness below. No
// process-global `vi.mock` is used: wrappers always fall through to the real
// implementation unless a test raises a flag.
const require = createRequire(import.meta.url);
const fsPromises = require("node:fs/promises") as typeof import("node:fs/promises");
const originalStat = fsPromises.stat;
const originalReaddir = fsPromises.readdir;
let statFailure: NodeJS.ErrnoException | null = null;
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
  brokenListing = false;
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

afterAll(() => {
  Object.defineProperty(fsPromises, "stat", {
    configurable: true,
    writable: true,
    value: originalStat,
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
    // Per-file/per-dir read errors are swallowed by the walker; a broken
    // listing still escapes, which is the route into the handler's error
    // branch.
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

  it("still returns a real result when nothing is failing", async () => {
    const ws = workspace();
    const logSilent = vi.fn();
    await withRoutes(ws, logSilent, async (base) => {
      const res = await doFetch(`${base}/api/search?q=needle`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { results: { path: string }[] };
      expect(body.results.map((r) => r.path)).toContain("note.txt");
      expect(logSilent).not.toHaveBeenCalled();
    });
  });
});
