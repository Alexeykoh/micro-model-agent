import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";

const ctx: PolicyContext = {
  baseDir: "C:\\work",
  home: "C:\\Users\\alex",
  hostname: "PC",
  username: "alex",
  env: {},
};

const external = (config: DataPolicyConfig = DEFAULT_DATA_POLICY) =>
  createGuard({
    config,
    target: { kind: "provider", trusted: false, host: "api.openai.com" },
    ctx,
  });

const local = (config: DataPolicyConfig = DEFAULT_DATA_POLICY) =>
  createGuard({
    config,
    target: { kind: "provider", trusted: true, host: "localhost" },
    ctx,
  });

describe("field-aware DLP", () => {
  it("masks secret/PII values by field name in objects, keys stay intact", () => {
    const g = external();
    const obj = {
      password: "hunter2",
      userName: "alice",
      phones: ["+7 (912) 345-67-89"],
      items: [{ fullName: "Иван Иванов" }],
    };
    const r = g.filterClient(obj);
    expect(r.password).toBe("[SECRET]");
    expect(String(r.userName)).toMatch(/^(?:\[PII\]|<PII:)/);
    expect(String(r.phones[0])).toMatch(/^(?:\[PII\]|<PII:)/);
    expect(String(r.items[0].fullName)).toMatch(/^(?:\[PII\]|<PII:)/);
    expect(r.userName).not.toContain("alice");
    expect(String(r.items[0].fullName)).not.toContain("Иван");
    expect(Object.keys(r)).toEqual(["password", "userName", "phones", "items"]);
  });

  it("local trusted sees PII field values but not secret fields", () => {
    const r = local().filterClient({ userName: "alice", password: "hunter2" });
    expect(r.userName).toBe("alice");
    expect(r.password).toBe("[SECRET]");
  });

  it("honours custom sensitiveFields/secretFields with globs", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      sensitiveFields: ["employee*"],
      secretFields: ["signingKey"],
    };
    const r = external(config).filterClient({
      employeeId: "EMP-17",
      nested: { signingKey: "a1b2c3d4e5" },
      plain: "keep",
    });
    expect(String(r.employeeId)).toMatch(/^(?:\[PII\]|<PII:)/);
    expect(r.employeeId).not.toContain("EMP-17");
    expect(r.nested.signingKey).toBe("[SECRET]");
    expect(r.plain).toBe("keep");
  });

  it("masks JSON secrets with quoted keys and field JSON in free text", () => {
    const g = external();
    const r = g.sanitizeChat([
      { role: "user", content: '{"password":"Secret12345","userName":"alice"}' },
    ]);
    const text = String((r.messages as Array<{ content: string }>)[0].content);
    expect(text).not.toContain("Secret12345");
    expect(text).not.toContain("alice");
    expect(text).toContain('"password"');
    expect(text).toContain('"userName"');
  });

  it("masks code assignments with sensitive field names", () => {
    const g = external();
    const r = g.sanitizeChat([
      { role: "user", content: 'const userName = "alice"; const password = "Secret12345";' },
    ]);
    const text = String((r.messages as Array<{ content: string }>)[0].content);
    expect(text).not.toContain("alice");
    expect(text).not.toContain("Secret12345");
    expect(text).toContain("const userName =");
  });

  it("does not touch generic name/role/id or comparisons", () => {
    const src = 'if (password === confirmPassword) { return { name: "tool", role: "user", id: "x" }; }';
    const r = external().sanitizeChat([{ role: "user", content: src }]);
    expect((r.messages as Array<{ content: string }>)[0].content).toBe(src);
  });

  it("tool definition identifiers stay intact even when schema has sensitive field names", () => {
    const g = external();
    const tools = [
      {
        name: "login",
        description: "login with password",
        parameters: {
          type: "object",
          properties: { password: { type: "string", description: "password" } },
        },
      },
    ];
    const r = g.sanitizeChat([{ role: "user", content: "hi" }], tools);
    const out = r.tools as typeof tools;
    expect(out[0].name).toBe("login");
    expect(Object.keys(out[0].parameters.properties)).toEqual(["password"]);
  });

  it("mask is idempotent", () => {
    const r = external().filterClient({ password: "[SECRET]", userName: "[PII]" });
    expect(r).toEqual({ password: "[SECRET]", userName: "[PII]" });
  });
});
