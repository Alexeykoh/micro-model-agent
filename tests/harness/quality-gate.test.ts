// Гейт H18.5: `harness validate` обязателен в quality, а валидатор обязан
// ловить структурную ошибку харнесса (скилл без description). Тест красный,
// если validate убрать из цепочки или сломать валидатор.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateHarness,
  type HarnessValidateInput,
  type ValidateSkillInput,
} from "../../src/modules/harness";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), "utf8");

interface PackageJson {
  scripts?: Record<string, string>;
}

function scripts(): Record<string, string> {
  return (JSON.parse(read("package.json")) as PackageJson).scripts ?? {};
}

function badSkill(): ValidateSkillInput {
  return {
    name: "bad",
    dirName: "bad",
    sourcePath: "/proj/skills/bad/SKILL.md",
    description: "",
    keywords: ["bad"],
    chars: 5,
    content: "# bad",
  };
}

describe("harness validate is a quality gate", () => {
  it("runs through both quality chains", () => {
    const all = scripts();
    expect(all.quality).toContain("quality:harness");
    expect(all["quality:posix"]).toContain("quality:harness");
    expect(all["quality:harness"]).toContain("scripts/harness-gate.ts");

    const wrapper = read("scripts/harness-gate.ts");
    expect(wrapper).toContain('"src/cli/main.ts"');
    expect(wrapper).toContain('"harness"');
    expect(wrapper).toContain('"validate"');
  });

  it("is wired into the CI quality job", () => {
    expect(read(".github/workflows/quality.yml")).toContain("bun run quality:harness");
  });

  it("fails a skill without a description", () => {
    const input: HarnessValidateInput = {
      skills: { health: { status: "ok" }, items: [badSkill()] },
    };
    const report = validateHarness(input, { fileExists: () => true });
    const metadata = report.checks.find((entry) => entry.id === "skills.metadata");
    expect(metadata?.status).toBe("fail");
    expect(metadata?.issues?.[0]?.message).toContain("description missing");
    expect(report.ok).toBe(false);
  });
});
