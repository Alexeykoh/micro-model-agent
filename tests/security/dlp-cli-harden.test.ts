import { describe, it, expect } from "bun:test";
import { redactConfigSecrets } from "../../src/config/redact";
import { assistantEntries, sanitizeToolArgs } from "../../src/core/session-log-messages";
import { buildDoctorReport } from "../../src/core/doctor";
import { sanitizeUrl } from "../../src/modules/security/network-validator";

describe("DLP cli harden", () => {
  it("masks clientSecret/accessToken and array parentKey", () => {
    const cfg: any = {
      provider: { entries: [{ apiKey: "sk-1", clientSecret: "cs-1", accessToken: "at-1", refreshToken: "rt-1", privateKey: "pk-1" }] },
      mcpServers: { a: { env: { TOKEN: "t" } } },
    };
    const out = redactConfigSecrets(cfg);
    expect(out.provider.entries[0].clientSecret).toBe("***");
    expect(out.provider.entries[0].accessToken).toBe("***");
    expect(out.provider.entries[0].refreshToken).toBe("***");
    expect(out.provider.entries[0].privateKey).toBe("***");
    // array parentKey: apiKey inside array should be masked
    const cfg2: any = { items: [{ apiKey: "secret123" }, { client_secret: "cs2" }] };
    // This structure nests under unknown key, but array handling with parentKey preserved for strings?
    // Test array of objects containing secret keys via walk recursion
    const out2 = redactConfigSecrets(cfg2);
    expect(out2.items[0].apiKey).toBe("***");
    expect(out2.items[1].client_secret).toBe("***");
  });

  it("assistant log uses strict sanitize (sanitizeSessionLogContent)", () => {
    const entries = assistantEntries("api_key=sk-super-secret-value-1234567890", undefined, undefined, 1, undefined, undefined);
    const content = (entries.find((e) => (e as any).type === "assistant") as any).content as string;
    expect(content).not.toContain("sk-super-secret-value");
    expect(content).toContain("[REDACTED]");
  });

  it("doctor sanitizes baseUrl", () => {
    const report = buildDoctorReport({
      config: {
        model: "test",
        contextWindow: 1000,
        provider: { active: "openai", type: "openai", baseUrl: "https://example.com?api_key=secret123", entries: [] },
        tools: { defaultTags: [] },
        locale: "en",
      } as any,
      configDir: "/tmp",
      baseDir: "/tmp",
    });
    const providerSection = report.sections.find((s) => s.title === "Provider")!;
    const baseLine = providerSection.lines.find((l) => l.startsWith("baseUrl:"));
    expect(baseLine).toBeDefined();
    expect(baseLine).not.toContain("secret123");
  });
});
