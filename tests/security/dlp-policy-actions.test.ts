import { describe, expect, it } from "vitest";
import { createGuard, EgressBlockedError } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { DataPolicyConfig, GuardDiagnostic } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import {
  beginEgressTurn,
  endEgressTurn,
  recordEgressTurn,
  resetEgressTurnJournal,
} from "../../src/modules/security/data-policy/turn-journal";

const ctx: PolicyContext = {
  baseDir: "C:\\work",
  home: "C:\\Users\\alex",
  hostname: "PC",
  username: "alex",
  env: {},
};

function guard(config: DataPolicyConfig, diags: GuardDiagnostic[] = [], targetTrusted = false) {
  return createGuard({
    config,
    target: { kind: "provider", trusted: targetTrusted, host: "api.openai.com" },
    ctx,
    onDiagnostic: (d) => diags.push(d),
  });
}

describe("policy actions and audit mode", () => {
  it("mode=audit does not change payload but reports audited stats/hits", () => {
    resetEgressTurnJournal();
    beginEgressTurn("s-audit");
    const diags: GuardDiagnostic[] = [];
    const config: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, mode: "audit" };
    const g = createGuard({
      config,
      target: { kind: "provider", trusted: false, host: "api.openai.com" },
      ctx,
      onDiagnostic: (d) => {
        const dd = { ...d, sessionId: "s-audit" };
        diags.push(dd);
        recordEgressTurn(dd);
      },
    });
    const src = 'api_key=sk-abcdefghij0123456789 "userName":"alice"';
    const r = g.sanitizeChat([{ role: "user", content: src }]);
    expect((r.messages as Array<{ content: string }>)[0].content).toBe(src);
    expect(r.changed).toBe(false);
    expect(diags.some((d) => d.outcome === "audited" && (d.stats?.secret ?? 0) > 0)).toBe(true);
    const summary = endEgressTurn("s-audit");
    expect(summary?.audit).toBe(true);
    expect(summary?.total).toBeGreaterThan(0);
  });

  it("classActions secret=block throws and prevents inner provider call", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      classActions: { secret: "block" },
    };
    const diags: GuardDiagnostic[] = [];
    expect(() =>
      guard(config, diags).sanitizeChat([{ role: "user", content: "api_key=sk-abcdefghij0123456789" }]),
    ).toThrow(EgressBlockedError);
    expect(diags.some((d) => d.outcome === "aborted" && d.cause?.includes("policy block: secret"))).toBe(true);
  });

  it("classActions pii=allow leaves PII but still masks secrets", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      classActions: { pii: "allow" },
    };
    const g = guard(config);
    const r = g.sanitizeChat([
      { role: "user", content: "phone +7 (912) 345-67-89 api_key=sk-abcdefghij0123456789" },
    ]);
    const text = String((r.messages as Array<{ content: string }>)[0].content);
    expect(text).toContain("+7 (912) 345-67-89");
    expect(text).not.toContain("sk-abcdefghij0123456789");
  });

  it("classActions path=audit leaves path intact but diagnostics show audited", () => {
    const diags: GuardDiagnostic[] = [];
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      classActions: { path: "audit" },
    };
    const g = guard(config, diags);
    const src = "open C:\\work\\src\\a.ts";
    const r = g.sanitizeChat([{ role: "user", content: src }]);
    expect((r.messages as Array<{ content: string }>)[0].content).toBe(src);
    expect(diags.some((d) => d.outcome === "audited" && (d.stats?.path ?? 0) > 0)).toBe(true);
  });

  it("confidenceOverrides changes per-class threshold", () => {
    const piiText = "Иванов Иван Иванович";
    const low = {
      ...DEFAULT_DATA_POLICY,
      confidenceOverrides: { pii: 0.9 },
    };
    expect(
      (guard(low).sanitizeChat([{ role: "user", content: piiText }]).messages as Array<{ content: string }>)[0]
        .content,
    ).toBe(piiText);
    const accepting = { ...DEFAULT_DATA_POLICY, confidenceOverrides: { pii: 0.5 } };
    expect(
      (guard(accepting).sanitizeChat([{ role: "user", content: piiText }]).messages as Array<{
        content: string;
      }>)[0].content,
    ).not.toContain("Иванов");
  });

  it("filterClient honours block classes", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      classActions: { secret: "block" },
    };
    expect(() => guard(config).filterClient({ password: "hunter2" })).toThrow(EgressBlockedError);
  });

  it("audit mode does not abort on classifier error even with failClosed", () => {
    const diags: GuardDiagnostic[] = [];
    const config: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, mode: "audit" };
    const g = createGuard({
      config,
      target: { kind: "api", trusted: false },
      ctx,
      onDiagnostic: (d) => diags.push(d),
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(g.filterClient(circular)).toBe(circular);
    expect(diags.some((d) => d.outcome === "passed" && typeof d.cause === "string")).toBe(true);
    expect(() =>
      guard({ ...config, customRules: [{ name: "bad", pattern: "(" }] }).sanitizeChat([
        { role: "user", content: "hello" },
      ]),
    ).not.toThrow();
  });
});
