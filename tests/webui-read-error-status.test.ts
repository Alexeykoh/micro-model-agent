/**
 * INV-15: `/api/file` отдавал `404` и на «файла нет», и на «не прочитали».
 * Второй исход обязан быть `500` + `module_degraded`: битый диск/права — не
 * удалённый файл.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ServerResponse } from "node:http";
import { serveFileRequest, type FileReadFs } from "../src/runtime/file-view";
import { t } from "../src/i18n/index";

const roots: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-read-error-"));
  roots.push(dir);
  writeFileSync(join(dir, "note.txt"), "hello");
  return dir;
}

/** Минимальный ответ: коду нужны только `writeHead`/`end`. */
function fakeResponse(): { res: ServerResponse; status: () => number; body: () => string } {
  let status = 0;
  let body = "";
  const res = {
    writeHead: (code: number) => {
      status = code;
      return res;
    },
    end: (value?: unknown) => {
      body = String(value ?? "");
    },
  } as unknown as ServerResponse;
  return { res, status: () => status, body: () => body };
}

function failingFs(code: string): FileReadFs {
  return {
    stat: async () => ({ isFile: () => true, size: 5 }),
    readFile: async () => {
      const err = new Error("read failed") as NodeJS.ErrnoException;
      err.code = code;
      throw err;
    },
  };
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("webui file read errors", () => {
  it("returns 500 + module_degraded when the file cannot be read", async () => {
    const dir = workspace();
    const logSilent = vi.fn();
    const out = fakeResponse();

    await serveFileRequest(
      out.res,
      new URL(`http://x/api/file?path=${encodeURIComponent("note.txt")}`),
      { workspace: dir, logger: { logSilent } },
      failingFs("EACCES"),
    );

    expect(out.status()).toBe(500);
    expect(out.body()).toBe(t("web.file.error.read_failed"));
    expect(logSilent).toHaveBeenCalledTimes(1);
    expect(logSilent.mock.calls[0][2]).toMatchObject({
      source: "module:webui",
      operation: "webui.file.read",
      kind: "failed",
    });
  });

  it("keeps 404 for a file that is genuinely gone", async () => {
    const dir = workspace();
    const logSilent = vi.fn();
    const out = fakeResponse();

    await serveFileRequest(
      out.res,
      new URL(`http://x/api/file?path=${encodeURIComponent("note.txt")}`),
      { workspace: dir, logger: { logSilent } },
      failingFs("ENOENT"),
    );

    expect(out.status()).toBe(404);
    expect(logSilent).not.toHaveBeenCalled();
  });
});
