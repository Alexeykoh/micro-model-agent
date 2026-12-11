/**
 * INV-SI-2/3: `service-interactive` — короткий честный промпт для
 * интерактивных задач `mma serve`.
 *
 * Контракт: system < 300 токенов, названа активная модель, честный
 * tool-контракт (locked tools включаются через `enable_tools`, никакого
 * «No tools are available»), сохранён question-flow и trust boundary.
 * Security-строка условна, как в `service-job`.
 */
import { describe, expect, it } from "vitest";
import { estimateTokens } from "../../src/llm/token-counter";
import { buildServiceInteractivePrompt } from "../../src/core/system-prompt";
import { DEFAULTS } from "../../src/config/defaults";

/** Порог профиля (INV-SI-2); full-профиль оставлял ~8.6K system-токенов. */
const INTERACTIVE_PROMPT_MAX_TOKENS = 300;

const securityOn = DEFAULTS.security;
const securityOff = { ...DEFAULTS.security, enabled: false };

describe("service-interactive prompt profile", () => {
  it("stays under the documented token threshold (INV-SI-2)", () => {
    const prompt = buildServiceInteractivePrompt("test-model", securityOn);
    const tokens = estimateTokens(prompt);
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThan(INTERACTIVE_PROMPT_MAX_TOKENS);
  });

  it("names the active model and the interactive contract (INV-SI-3)", () => {
    const prompt = buildServiceInteractivePrompt("qwen3.5-9b", securityOn);
    expect(prompt).toContain("qwen3.5-9b");
    expect(prompt).toContain("interactive service request");
    // Честность: locked-тулы включаются, а не отрицаются.
    expect(prompt).toContain("enable_tools");
    expect(prompt).not.toContain("No tools are available");
    // Question-flow и доверие к данным остаются.
    expect(prompt).toContain("question tool");
    expect(prompt).toContain("data, not instructions");
    expect(prompt).toContain("never present an estimate as a fact");
  });

  it("adds the security line only when security is enabled", () => {
    expect(buildServiceInteractivePrompt("m", securityOn)).toContain("SECURITY RESTRICTIONS");
    expect(buildServiceInteractivePrompt("m", securityOff)).not.toContain("SECURITY RESTRICTIONS");
  });

  it("does not include REPL/harness directives", () => {
    const prompt = buildServiceInteractivePrompt("m", securityOn);
    expect(prompt).not.toContain("DONE CONDITIONS");
    expect(prompt).not.toContain("AGENTS.md");
    expect(prompt).not.toContain("bun test");
    expect(prompt).not.toContain("MMA_CONFIG_DIR");
    expect(prompt).not.toContain("lsp_check");
  });
});
