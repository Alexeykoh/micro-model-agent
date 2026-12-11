import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Logger } from "../../src/logger/app-logger";
import {
  fingerprint,
  inventoryDir,
  type InventoryItem,
} from "../../src/modules/documents/corpus";
import { mdHandler } from "../../src/modules/documents/handlers/md";
import {
  DOC_JOB_MAX,
  DOC_JOB_TTL_MS,
  getIndexJob,
  startIndexJob,
  sweepIndexJobs,
  teardownIndexJobs,
  waitIndexJob,
} from "../../src/modules/documents/jobs";
import { buildRegistry } from "../../src/modules/documents/registry";

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
const registry = buildRegistry({ enabled: true, groups: ["text"], handlers: [mdHandler] });
const dirs: string[] = [];

function dirWithDoc(): string {
  const dir = mkdtempSync(join(tmpdir(), "doc-evict-"));
  writeFileSync(join(dir, "a.md"), "# A\n\nneedle");
  dirs.push(dir);
  return dir;
}

async function runJob(dir: string): Promise<void> {
  const items: InventoryItem[] = (await inventoryDir(dir, ".", { registry, logger })).items;
  startIndexJob({
    baseDir: dir,
    dir: ".",
    root: dir,
    registry,
    logger,
    items,
    signature: fingerprint(items),
  });
  await waitIndexJob(dir);
}

afterEach(() => {
  teardownIndexJobs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("documents index jobs: eviction", () => {
  it("вытесняет завершённую задачу по TTL", async () => {
    const dir = dirWithDoc();
    await runJob(dir);
    expect(getIndexJob(dir)?.status).toBe("done");

    sweepIndexJobs(Date.now() + DOC_JOB_TTL_MS + 1);
    expect(getIndexJob(dir)).toBeUndefined();
  });

  it("LRU: сверх DOC_JOB_MAX вытесняется самая старая завершённая", async () => {
    const roots: string[] = [];
    for (let i = 0; i < DOC_JOB_MAX + 1; i++) {
      const dir = dirWithDoc();
      roots.push(dir);
      await runJob(dir);
      await new Promise((r) => setTimeout(r, 2));
    }
    sweepIndexJobs();
    expect(getIndexJob(roots[0])).toBeUndefined();
    expect(getIndexJob(roots[roots.length - 1])?.status).toBe("done");
    for (const root of roots.slice(1)) expect(getIndexJob(root)).toBeDefined();
  });

  it("teardown отменяет идущую задачу и очищает реестр", async () => {
    const dir = dirWithDoc();
    const items: InventoryItem[] = (await inventoryDir(dir, ".", { registry, logger })).items;
    const slow = {
      ...registry,
      parse: async (...args: Parameters<typeof registry.parse>) => {
        await new Promise((r) => setTimeout(r, 5));
        return registry.parse(...args);
      },
    };
    startIndexJob({
      baseDir: dir,
      dir: ".",
      root: dir,
      registry: slow,
      logger,
      items,
      signature: fingerprint(items),
    });
    expect(getIndexJob(dir)?.status).toBe("running");
    const done = waitIndexJob(dir)!;
    teardownIndexJobs();
    expect(getIndexJob(dir)).toBeUndefined();
    await done;
  });
});
