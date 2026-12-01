import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Logger } from "../../src/logger/app-logger";
import {
  DocumentsCache,
  fingerprint,
  inventoryDir,
  type InventoryItem,
} from "../../src/modules/documents/corpus";
import { mdHandler } from "../../src/modules/documents/handlers/md";
import {
  cancelIndexJob,
  getIndexJob,
  startIndexJob,
  waitIndexJob,
} from "../../src/modules/documents/jobs";
import { buildRegistry, type DocumentRegistry } from "../../src/modules/documents/registry";

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
const base = buildRegistry({ enabled: true, groups: ["text"], handlers: [mdHandler] });
/** Замедляем разбор, чтобы успеть увидеть running/отмену. */
const slow = {
  ...base,
  parse: async (ctx: Parameters<DocumentRegistry["parse"]>[0], src: Parameters<DocumentRegistry["parse"]>[1]) => {
    await new Promise((r) => setTimeout(r, 5));
    return base.parse(ctx, src);
  },
} as DocumentRegistry;

function dirWithDocs(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), "doc-jobs-"));
  for (let i = 0; i < count; i++) {
    writeFileSync(join(dir, `f${i}.md`), `# F${i}\n\nneedle ${i}`);
  }
  return dir;
}

async function inventory(dir: string): Promise<InventoryItem[]> {
  const inv = await inventoryDir(dir, ".", { registry: base, logger });
  return inv.items;
}

describe("documents index jobs", () => {
  it("фоновая сборка доводит индекс до конца и пишет кэш", async () => {
    const dir = dirWithDocs(60);
    try {
      const items = await inventory(dir);
      const job = startIndexJob({
        baseDir: dir,
        dir: ".",
        root: dir,
        registry: slow,
        logger,
        items,
        signature: fingerprint(items),
      });
      expect(job.status).toBe("running");
      expect(job.total).toBe(60);

      await waitIndexJob(dir);
      const done = getIndexJob(dir);
      expect(done?.status).toBe("done");
      expect(done?.processed).toBe(60);
      const cache = new DocumentsCache(join(dir, ".mma"), { root: dir }).load();
      expect(cache?.length).toBe(60);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("отмена останавливает сборку и оставляет частичный результат", async () => {
    const dir = dirWithDocs(60);
    try {
      const items = await inventory(dir);
      startIndexJob({
        baseDir: dir,
        dir: ".",
        root: dir,
        registry: slow,
        logger,
        items,
        signature: fingerprint(items),
      });
      expect(cancelIndexJob(dir)).toBe(true);
      await waitIndexJob(dir);
      const job = getIndexJob(dir);
      expect(job?.status).toBe("cancelled");
      expect(job?.processed ?? 0).toBeLessThan(60);
      expect(cancelIndexJob(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
