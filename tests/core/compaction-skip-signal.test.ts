import { describe, it, expect } from "vitest";
import {
  compactLegacyInterval,
  compactLegacyOverflow,
  compactLegacyQuality,
  type LegacyCompactionDeps,
} from "../../src/core/agent/compaction-legacy";
import type { CompactionLogInfo } from "../../src/core/session-log-telemetry";

function makeDeps(overrides: {
  compact?: () => unknown | null;
  tokens?: number;
  quality?: number;
}): { deps: LegacyCompactionDeps; logs: CompactionLogInfo[]; state: { iteration: number; lastForcedCompactionIteration: number } } {
  const logs: CompactionLogInfo[] = [];
  const state = { iteration: 4, lastForcedCompactionIteration: -100 };
  const deps: LegacyCompactionDeps = {
    contextManager: {
      needsCompaction: () => true,
      compact: overrides.compact ?? (() => null),
      getQuality: () => overrides.quality ?? 100,
      getCompactionCount: () => 1,
      getEstimatedTokens: () => overrides.tokens ?? 10,
      getBudget: () => ({ history: 1000 }),
      getKnownFiles: () => [],
    },
    logger: { debug: () => {}, diagnostic: () => {} },
    slog: { logCompaction: (info) => logs.push(info) },
    hallucinationDetector: { addKnownFiles: () => {} },
    summarize: async () => null,
  };
  return { deps, logs, state };
}

/**
 * W6 (INV-15): legacy-компакция, которая не смогла ужать контекст, возвращала
 * `null` и молчала — «не требовалась» и «не уменьшила» были неотличимы.
 * Теперь остаётся запись `compaction` с `reason: "skipped_no_reduction"`.
 */
describe("legacy-компакция: no-op оставляет skipped_no_reduction", () => {
  it("интервал: ровно одна запись при отсутствии сокращения", async () => {
    const { deps, logs, state } = makeDeps({});
    await compactLegacyInterval(deps, state.iteration);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      reason: "skipped_no_reduction",
      iteration: 4,
      strategy: "legacy",
    });
  });

  it("качество: сигнал вместо тихого выхода", async () => {
    const { deps, logs, state } = makeDeps({ quality: 10 });
    await compactLegacyQuality(deps, state);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ reason: "skipped_no_reduction", iteration: 4 });
  });

  it("переполнение: сигнал вместо тихого выхода", async () => {
    const { deps, logs, state } = makeDeps({ tokens: 5000 });
    await compactLegacyOverflow(deps, state.iteration);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ reason: "skipped_no_reduction", iteration: 4 });
  });

  it("успешное сокращение пишет запись со своей причиной, а не skipped", async () => {
    const { deps, logs, state } = makeDeps({
      compact: () => ({ reducedBy: 100, strategy: "summarize" }),
    });
    await compactLegacyInterval(deps, state.iteration);
    expect(logs).toHaveLength(1);
    expect(logs[0].reason).toBe("interval");
  });
});
