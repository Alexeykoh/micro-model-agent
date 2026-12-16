import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";
import { BASE, CANARY, SECRET, TERM, canaryCorpus, PATH } from "./helpers/dlp-corpus";

const ctx: PolicyContext = {
  baseDir: BASE,
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex" },
  workspaceRoots: [],
};

const config: DataPolicyConfig = {
  ...DEFAULT_DATA_POLICY,
  pseudonymize: false,
  providerBlockGlobs: ["secret/**"],
  sensitiveTerms: [TERM],
  customRules: [{ name: "emp-id", pattern: "EMP-\\d{6}", dataClass: "pii", confidence: 0.95 }],
};

function guard() {
  return createGuard({
    config,
    target: { kind: "provider", trusted: false, host: "api.example.com" },
    ctx,
  });
}

const FIELD_OBJECT = { password: SECRET, userName: "alice-canary", notes: "hello world 42" };

describe("DLP canary corpus (single source for evasions)", () => {
  const cases = canaryCorpus();
  expect(cases.length).toBeGreaterThanOrEqual(20);

  for (const item of cases) {
    it(`no canary leaks: ${item.name}`, () => {
      const g = guard();
      let body: string;
      if (item.surface === "client") {
        const payload =
          item.name === "field-object"
            ? FIELD_OBJECT
            : item.name === "json-field-user"
              ? { userName: "alice-canary" }
              : { args: { password: "ALICE-CANARY" } };
        body = JSON.stringify(g.filterClient(payload));
      } else if (item.surface === "output") {
        body = g.filterOutput!(item.input);
      } else {
        const r = g.sanitizeChat([{ role: "user", content: item.input }]);
        body = JSON.stringify(r.messages);
      }
      expect(body, item.name).not.toContain(CANARY);
      expect(body, item.name).not.toContain("alice-canary");
      expect(body, item.name).not.toContain("ALICE-CANARY");
      expect(body, item.name).not.toContain(TERM);
      expect(body, item.name).not.toContain("C:\\\\work");
    });
  }

  it("benign control text is preserved", () => {
    const g = guard();
    const benign = "hello world, answer is 42; 2026-11-02T10:00:00.000Z";
    const r = g.sanitizeChat([{ role: "user", content: benign }]);
    expect(JSON.stringify(r.messages)).toContain(benign);
    expect(g.filterClient({ notes: "hello world 42" }).notes).toBe("hello world 42");
  });

  it("custom rule is covered by canary corpus", () => {
    const g = guard();
    const r = g.filterClient({ id: "EMP-123456" });
    expect(JSON.stringify(r)).not.toContain("EMP-123456");
  });

  it("raw secret marker is actually present in the raw corpus input", () => {
    expect(canaryCorpus().find((c) => c.name === "raw-secret")?.input).toContain(SECRET);
    expect(canaryCorpus().find((c) => c.name === "raw-path")?.input).toContain(PATH);
  });
});
