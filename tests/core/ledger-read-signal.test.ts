import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextLedger } from "../../src/core/context/ledger";
import type { Diagnostic } from "../../src/output/types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-ledger-read-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * W6 (INV-15): нечитаемый durable-леджер раньше возвращался молча — пустой
 * леджер и «леджер не прочитан» были неотличимы. Сигнал `context_degraded`
 * (операция `context.ledger.read`) обязан оставить причину.
 */
describe("ContextLedger: провал чтения оставляет context_degraded", () => {
  it("пишет один сигнал с операцией чтения и причиной", () => {
    // Каталог существует, но readFileSync на нём падает (EISDIR) — тот же
    // отказ, что нечитаемый файл леджера.
    const unreadable = join(dir, "ledger-as-dir");
    mkdirSync(unreadable);
    const seen: Diagnostic[] = [];

    new ContextLedger(unreadable, 10, (d) => seen.push(d)).load();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      source: "core",
      operation: "context.ledger.read",
      kind: "degraded",
      recoverable: true,
    });
    expect(seen[0].cause).toMatch(/ledger read failed/);
  });
});
