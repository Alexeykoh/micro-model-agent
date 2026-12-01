import { describe, expect, test } from "bun:test";
import { renderHarnessDiff } from "../../src/cli/harness-diff-render";
import { t } from "../../src/i18n/index";
import {
  diffHarnessViews,
  type HarnessView,
} from "../../src/modules/harness";

function view(over: Partial<HarnessView> = {}): HarnessView {
  return {
    schema: "mma.harness/1",
    source: { kind: "live", ts: "2026-12-01T00:00:00Z" },
    coverage: {
      system: "full",
      blocks: "full",
      tools: "full",
      skills: "full",
      memory: "full",
      config: "full",
    },
    system: {
      sha256: "0000000000000000",
      chars: 10,
      clipped: false,
      blocks: [],
    },
    tools: [],
    skills: { available: 1, names: ["mma"] },
    memory: { preferences: 1, files: [] },
    config: { model: "m" },
    warnings: [],
    ...over,
  };
}

describe("renderHarnessDiff", () => {
  test("section labels are localized, not raw i18n keys", () => {
    const lines = renderHarnessDiff(diffHarnessViews(view(), view()), t);
    const text = lines.join("\n");
    expect(text).not.toContain("field_");
    expect(text).toContain(t("cli.harness.field_skills"));
    expect(text).toContain(t("cli.harness.field_memory"));
    expect(text).toContain(t("cli.harness.field_config"));
  });
});
