import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Indexer } from "../../../src/modules/indexer/walker";
import { IndexCache, CACHE_VERSION } from "../../../src/modules/indexer/cache";
import { IndexerModule } from "../../../src/modules/indexer/module";

let tempDir: string | null = null;

function makeProject(): string {
  tempDir = mkdtempSync(join(tmpdir(), "mma-cache-"));
  const write = (rel: string, content = "x") => {
    const full = join(tempDir!, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  };
  write("src/app.ts", "export const app = 1");
  write("src/util.ts", "export const util = 2");
  return tempDir;
}

function cacheFor(dir: string, cacheDir = join(dir, ".mma")): IndexCache {
  return new IndexCache(cacheDir, {
    root: dir,
    signature: () => new Indexer(dir).scanSignature(),
  });
}

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

describe("Indexer.scanSignature", () => {
  it("is stable for an unchanged tree", async () => {
    const dir = makeProject();
    expect(await new Indexer(dir).scanSignature()).toBe(await new Indexer(dir).scanSignature());
  });

  it("changes when a file is added, edited or removed", async () => {
    const dir = makeProject();
    const before = await new Indexer(dir).scanSignature();

    writeFileSync(join(dir, "src", "new-file.ts"), "export const n = 3");
    const afterAdd = await new Indexer(dir).scanSignature();
    expect(afterAdd).not.toBe(before);

    writeFileSync(join(dir, "src", "new-file.ts"), "export const n = 3333");
    const afterEdit = await new Indexer(dir).scanSignature();
    expect(afterEdit).not.toBe(afterAdd);

    rmSync(join(dir, "src", "util.ts"));
    expect(await new Indexer(dir).scanSignature()).not.toBe(afterEdit);
  });
});

describe("IndexCache validation", () => {
  it("round-trips a fresh index", async () => {
    const dir = makeProject();
    const cache = cacheFor(dir);
    const result = await new Indexer(dir).walk();
    await cache.save(result);

    const loaded = await cacheFor(dir).load();
    expect(loaded).not.toBeNull();
    expect(loaded?.files.map((f) => f.path).sort()).toEqual(
      result.files.map((f) => f.path).sort(),
    );
  });

  it("rejects the cache after the tree changed", async () => {
    const dir = makeProject();
    const cache = cacheFor(dir);
    await cache.save(await new Indexer(dir).walk());

    writeFileSync(join(dir, "src", "app.ts"), "export const app = 999999");
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("rejects a cache written for a different root", async () => {
    const dir = makeProject();
    const cache = cacheFor(dir);
    await cache.save(await new Indexer(dir).walk());

    const other = join(dir, "src"); // any path !== dir
    const foreign = new IndexCache(join(dir, ".mma"), {
      root: other,
      signature: () => new Indexer(dir).scanSignature(),
    });
    expect(await foreign.load()).toBeNull();
  });

  it("rejects a legacy raw-IndexResult cache (no envelope)", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({ files: [], totalSize: 0 }),
    );
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("rejects a cache written by an older schema version", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({
        version: CACHE_VERSION - 1,
        root: dir,
        signature: await new Indexer(dir).scanSignature(),
        result: { files: [], totalSize: 0 },
      }),
    );
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("rejects a cache written by a newer schema version", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({
        version: CACHE_VERSION + 1,
        root: dir,
        signature: await new Indexer(dir).scanSignature(),
        result: { files: [], totalSize: 0 },
      }),
    );
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("rejects an envelope whose result has a foreign shape (no files array)", async () => {
    // Чужая версия агента / будущая схема: версия совпала, форма — нет.
    // Без проверки формы это падало бы на `index.files.length` при старте.
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({
        version: CACHE_VERSION,
        root: dir,
        signature: await new Indexer(dir).scanSignature(),
        result: { totalSize: 0 },
      }),
    );
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("rejects an envelope with malformed file entries", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({
        version: CACHE_VERSION,
        root: dir,
        signature: await new Indexer(dir).scanSignature(),
        result: { files: [{ path: 42, language: "ts", exports: [], size: 1 }], totalSize: 1 },
      }),
    );
    expect(await cacheFor(dir).load()).toBeNull();
  });

  it("buildIndex rebuilds instead of crashing on a foreign-shape cache file", async () => {
    // Сценарий пользователя: кэш записала другая версия агента.
    // Должен быть тихий переобход + самопочинка файла, а не TypeError.
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "index-cache.json"),
      JSON.stringify({
        version: CACHE_VERSION,
        root: dir,
        signature: await new Indexer(dir).scanSignature(),
        result: { files: "oops", totalSize: "lots" },
      }),
    );
    const mod = new IndexerModule({ baseDir: dir, cacheDir });
    const result = await mod.buildIndex();
    expect(result?.files).toHaveLength(2);
    expect(mod.getPromptMap()).toContain("[Index:");
    // Файл кэша после переобхода снова валиден.
    expect(await cacheFor(dir).load()).not.toBeNull();
  });

  it("invalidate() removes the cache file", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    const cache = cacheFor(dir);
    await cache.save(await new Indexer(dir).walk());
    expect(readFileSync(join(cacheDir, "index-cache.json"), "utf-8")).toBeTruthy();

    cache.invalidate();
    expect(await cacheFor(dir).load()).toBeNull();
  });
});

describe("IndexCache read status (INV-15)", () => {
  function capturingLogger(): {
    logger: { warn(msg: string, meta?: Record<string, unknown>): void; debug(msg: string, meta?: Record<string, unknown>): void };
    warns: Array<{ msg: string; meta?: Record<string, unknown> }>;
  } {
    const warns: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    return {
      warns,
      logger: {
        warn(msg, meta) {
          warns.push({ msg, ...(meta ? { meta } : {}) });
        },
        debug() {},
      },
    };
  }

  it("distinguishes an absent cache from a corrupt one", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");
    const capture = capturingLogger();
    const absent = new IndexCache(cacheDir, { root: dir, logger: capture.logger });
    expect(await absent.loadWithStatus()).toEqual({ status: "absent" });

    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "index-cache.json"), "{not json");
    const corrupt = new IndexCache(cacheDir, { root: dir, logger: capture.logger });
    const read = await corrupt.loadWithStatus();
    expect(read.status).toBe("corrupt");
    expect(capture.warns[0]).toMatchObject({ msg: "index cache read failed — rebuilding" });
    expect(capture.warns[0].meta?.operation).toBe("indexer.cache.read");
    // Прежний контракт `load()` не изменился.
    expect(await corrupt.load()).toBeNull();
  });
});

describe("IndexCache builtAt", () => {  it("persists and reads back builtAt", async () => {
    const dir = makeProject();
    const c = new IndexCache(dir);
    const result = { files: [], totalSize: 0 };
    await c.save(result);
    const fresh = new IndexCache(dir);
    expect(await fresh.load()).toEqual(result);
    expect(typeof fresh.getBuiltAt()).toBe("number");
  });

  it("returns null builtAt for an envelope without the field", async () => {
    const dir = makeProject();
    writeFileSync(
      join(dir, "index-cache.json"),
      JSON.stringify({
        version: 2,
        root: "",
        signature: "",
        result: { files: [], totalSize: 0 },
      }),
    );
    const c = new IndexCache(dir);
    await c.load();
    expect(c.getBuiltAt()).toBeNull();
  });
});

describe("IndexerModule cache staleness", () => {
  it("rebuilds instead of serving a stale cache after a file is added", async () => {
    const dir = makeProject();
    const cacheDir = join(dir, ".mma");

    const first = new IndexerModule({ baseDir: dir, cacheDir });
    const r1 = await first.buildIndex();
    expect(r1?.files.some((f) => f.path.replace(/\\/g, "/").endsWith("src/new.ts"))).toBe(false);

    writeFileSync(join(dir, "src", "new.ts"), "export const fresh = 1");

    // A NEW module (fresh in-memory state) must notice the change instead of
    // loading the stale on-disk cache.
    const second = new IndexerModule({ baseDir: dir, cacheDir });
    const r2 = await second.buildIndex();
    expect(r2?.files.some((f) => f.path.replace(/\\/g, "/").endsWith("src/new.ts"))).toBe(true);
  });
});
