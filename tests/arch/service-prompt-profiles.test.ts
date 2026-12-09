import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * INV-SI-1/5/8: сервисные prompt-профили — внутренние.
 *
 * `service-job` и `service-interactive` выставляет сам сервис на время хода,
 * а не конфиг. Короткие профили собираются до fallback на `full`, снятие
 * скоупа безусловно (`finally`), а пустой allowlist остаётся строгим только
 * для job и не отрезает question/approve у interactive.
 */

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf-8");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("service prompt profiles", () => {
  it("keeps service profiles out of the user config enum", () => {
    const registry = read("src/config/registry-extra-agent.ts");
    const line = registry.split("\n").find((l) => l.includes('"promptProfile"')) ?? "";
    expect(line).toContain('"auto", "full", "large"');
    expect(line).not.toContain("service-");
    expect(read("src/config/defaults.ts")).toMatch(/promptProfile:\s*"auto"/);
  });

  it("builds every service profile before the full fallback", () => {
    const phase = read("src/core/agent/prompt-phase.ts");
    const fallbackAt = phase.indexOf("const systemBudget = resolveSystemBudget");
    expect(fallbackAt).toBeGreaterThan(-1);
    for (const profile of ["service-job", "service-interactive"]) {
      const branchAt = phase.indexOf(`promptProfile === "${profile}"`);
      expect(branchAt).toBeGreaterThan(-1);
      expect(branchAt).toBeLessThan(fallbackAt);
    }
    // Билдеры существуют и импортируются сборщиком.
    expect(read("src/core/system-prompt-service.ts")).toContain("export function buildServiceJobPrompt");
    expect(read("src/core/system-prompt-service-interactive.ts")).toContain(
      "export function buildServiceInteractivePrompt",
    );
    expect(phase).toContain("buildServiceJobPrompt");
    expect(phase).toContain("buildServiceInteractivePrompt");
  });

  it("applies and restores the turn scope in finally", () => {
    const runTask = read("src/modules/service/runtime/run-task.ts");
    expect(runTask).toContain('runner.agent.promptProfile = "service-job"');
    expect(runTask).toContain('runner.agent.promptProfile = "service-interactive"');
    expect(runTask).toContain("runner.toolCtx.toolAllowlist = priorAllow");
    expect(runTask).toContain("runner.agent.promptProfile = priorProfile");
    expect(runTask).toMatch(/finally\s*{\s*restoreScope\(\);/);
    // Job-allowlist не ослаблен: пустой список = «запрещено всё».
    expect(runTask).toContain("task.toolAllowlist?.length ? [...task.toolAllowlist] : []");
  });

  it("never persists a service profile through user config", () => {
    const serviceFiles = walk(join(ROOT, "src/modules/service")).map((p) =>
      relative(ROOT, p).split("\\").join("/"),
    );
    for (const file of serviceFiles) {
      expect(read(file)).not.toMatch(/config\.promptProfile\s*=/);
    }
  });
});
