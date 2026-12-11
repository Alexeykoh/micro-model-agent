import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileSource, MAX_DOCUMENT_BYTES } from "../../src/modules/documents/source";

let dir = "";
const path = "big.txt";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mma-doc-cap-"));
  await writeFile(join(dir, path), "x".repeat(32));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("fileSource: per-file byte cap", () => {
  it("файл больше лимита не читается и даёт понятную ошибку", async () => {
    await expect(fileSource(dir, path, { maxBytes: 16 }).bytes()).rejects.toThrow(/too large/);
  });

  it("файл в пределах лимита читается", async () => {
    const bytes = await fileSource(dir, path, { maxBytes: 64 }).bytes();
    expect(bytes.byteLength).toBe(32);
  });

  it("дефолтный лимит — 64 MiB", () => {
    expect(MAX_DOCUMENT_BYTES).toBe(64 * 1024 * 1024);
  });
});
