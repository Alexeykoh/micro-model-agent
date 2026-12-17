import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";

const ctx: PolicyContext = { baseDir: "C:\\work", hostname: "PC", username: "alex", env: {} };

const external = (config: DataPolicyConfig) =>
  createGuard({
    config,
    target: { kind: "provider", trusted: false, host: "api.openai.com" },
    ctx,
  });

describe("custom rules and exact-match terms", () => {
  it("masks matches of customRules and respects confidence threshold", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      customRules: [
        { name: "employee-id", pattern: "EMP-\\d{6}", dataClass: "pii", confidence: 0.95 },
      ],
    };
    const r = external({ ...config, pseudonymize: false }).filterClient({
      id: "EMP-123456",
      other: "EMP-1",
    });
    expect(r.id).toBe("[PII]");
    expect(r.other).toBe("EMP-1");

    const strict = external({ ...config, minConfidence: 0.96 }).filterClient({ id: "EMP-123456" });
    expect(strict.id).toBe("EMP-123456");
  });

  it("invalid regex rule does not break classification", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      customRules: [{ name: "broken", pattern: "(" }],
    };
    expect(() => external(config).filterClient({ text: "hello" })).not.toThrow();
    expect(external(config).filterClient({ text: "hello" }).text).toBe("hello");
  });

  it("masks exact sensitiveTerms case-insensitively with word boundaries", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      sensitiveTerms: ["Иванов Иван", "ACME-42", "ab", ""],
    };
    const g = external(config);
    const text = "клиент иванов иван из ACME-42; отчёт ACME-42X; ab";
    const out = g.sanitizeChat([{ role: "user", content: text }]);
    const projected = String((out.messages as Array<{ content: string }>)[0].content);
    expect(projected).not.toContain("иванов иван");
    expect(projected).not.toContain("ACME-42;");
    expect(projected).toContain("ACME-42X");
    expect(projected).toContain("ab");
  });

  it("custom rules work in both sanitizeChat and filterClient", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      customRules: [{ name: "ticket", pattern: "TCK-[A-Z]{2}\\d{3}", dataClass: "pii", confidence: 0.9 }],
    };
    const g = external(config);
    const msgs = g.sanitizeChat([{ role: "user", content: "see TCK-AB123" }]).messages as Array<{
      content: string;
    }>;
    expect(msgs[0].content).not.toContain("TCK-AB123");
    const obj = g.filterClient({ note: "see TCK-AB123" });
    expect(obj.note).not.toContain("TCK-AB123");
  });
});
