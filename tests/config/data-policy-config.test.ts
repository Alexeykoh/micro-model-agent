import { describe, expect, it } from "vitest";
import { DATA_POLICY_DEFS } from "../../src/config/registry-data-policy";
import { parseConfigValue } from "../../src/config/registry-parse";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";

describe("security.dataPolicy new keys", () => {
  it("has safe defaults", () => {
    expect(DEFAULT_DATA_POLICY.mode).toBe("enforce");
    expect(DEFAULT_DATA_POLICY.classActions).toEqual({});
    expect(DEFAULT_DATA_POLICY.confidenceOverrides).toEqual({});
    expect(DEFAULT_DATA_POLICY.sensitiveFields).toEqual([]);
    expect(DEFAULT_DATA_POLICY.secretFields).toEqual([]);
    expect(DEFAULT_DATA_POLICY.sensitiveTerms).toEqual([]);
    expect(DEFAULT_DATA_POLICY.customRules).toEqual([]);
    expect(DEFAULT_DATA_POLICY.responseScan).toBe(true);
    expect(DEFAULT_DATA_POLICY.responseClasses).toEqual(["secret"]);
  });

  function accepts(key: string, raw: string): boolean {
    const def = DATA_POLICY_DEFS.find((d) => d.key === key)!;
    const parsed = parseConfigValue(def, raw);
    if (!parsed.ok) return false;
    return !def.extraValidate || def.extraValidate({} as never, parsed.value) === null;
  }

  it("rejects unknown class action / bad regex / bad threshold", () => {
    expect(accepts("security.dataPolicy.classActions", JSON.stringify({ nope: "block" }))).toBe(false);
    expect(accepts("security.dataPolicy.classActions", JSON.stringify({ secret: "banana" }))).toBe(false);
    expect(accepts("security.dataPolicy.classActions", JSON.stringify({ secret: "block" }))).toBe(true);
    expect(accepts("security.dataPolicy.customRules", JSON.stringify([{ name: "x", pattern: "(" }]))).toBe(false);
    expect(accepts("security.dataPolicy.customRules", JSON.stringify([{ name: "x", pattern: "EMP-\\d{4}" }]))).toBe(true);
    expect(accepts("security.dataPolicy.confidenceOverrides", JSON.stringify({ pii: 2 }))).toBe(false);
    expect(accepts("security.dataPolicy.confidenceOverrides", JSON.stringify({ pii: 0.7 }))).toBe(true);
    expect(accepts("security.dataPolicy.responseClasses", JSON.stringify(["secret", "bogus"]))).toBe(false);
    expect(accepts("security.dataPolicy.responseClasses", JSON.stringify(["secret", "pii"]))).toBe(true);
  });

  it("lists all new keys with rebuild effect", () => {
    const keys = DATA_POLICY_DEFS.map((d) => d.key);
    for (const suffix of [
      "mode",
      "classActions",
      "confidenceOverrides",
      "sensitiveFields",
      "secretFields",
      "sensitiveTerms",
      "customRules",
      "responseScan",
      "responseClasses",
    ]) {
      expect(keys).toContain(`security.dataPolicy.${suffix}`);
    }
  });
});
