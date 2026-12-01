import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfigPhase } from "../../src/core/bootstrap/config-phase";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-config-phase-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function appLines(): Array<{ msg: string; meta: Record<string, unknown> | null }> {
  const path = join(dir, "logs", "app.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { msg: string; meta: Record<string, unknown> | null });
}

/**
 * W6 (INV-15): отказ audit-нотифаера/guard и синка манифеста сертификаций
 * раньше жил только в debug/молчании. Сигнал `egress_degraded` + `logSilent`
 * оставляет причину в `app.jsonl`.
 */
describe("initConfigPhase: egress-деградация оставляет egress_degraded", () => {
  it("пишет сигнал на отказ и нотифаера, и манифеста", async () => {
    await initConfigPhase(dir, undefined, undefined, {
      wireAuditEgress: async () => {
        throw new Error("notifier boom");
      },
      syncManifest: () => {
        throw new Error("manifest boom");
      },
    });

    const signals = appLines().filter((l) => l.meta?.signal === "egress_degraded");
    expect(signals).toHaveLength(2);
    expect(signals[0]?.meta).toMatchObject({
      signal: "egress_degraded",
      source: "module:security",
      operation: "egress.audit_notifier",
      kind: "degraded",
      cause: "notifier boom",
    });
    expect(signals[1]?.meta).toMatchObject({
      signal: "egress_degraded",
      source: "module:certification",
      operation: "egress.cert_manifest",
      kind: "degraded",
      cause: "manifest boom",
    });
  });

  it("не пишет сигнал при штатной обвязке", async () => {
    await initConfigPhase(dir, undefined, undefined, {
      wireAuditEgress: async () => {},
      syncManifest: () => ({ synced: false }),
    });
    expect(appLines().filter((l) => l.meta?.signal === "egress_degraded")).toEqual([]);
  });
});
