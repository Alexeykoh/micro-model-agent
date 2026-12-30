/**
 * DLP-регрессия из живых скриншотов: ключи `oc_sk_…` и пароль после
 * русской метки «Пароль:» на следующей строке уходили в модель как есть.
 */
import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { previewPromptText } from "../../src/modules/security/data-policy/preview";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";

const ctx: PolicyContext = {
  baseDir: "C:\\work\\proj",
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex", COMPUTERNAME: "DESKTOP-ABC123" },
  workspaceRoots: [],
};

const cfg: DataPolicyConfig = {
  ...DEFAULT_DATA_POLICY,
  pseudonymize: false,
  pathMode: "full",
};
const external = { kind: "provider" as const, trusted: false, host: "opencode.ai" };

function outbound(text: string): string {
  const guard = createGuard({ config: cfg, target: external, ctx });
  const r = guard.sanitizeChat([{ role: "user", content: text }]);
  return JSON.stringify(r.messages);
}

describe("DLP: ключи opencode и пароли в чате", () => {
  it("маскирует ключ oc_sk_… в предпросмотре и на egress", () => {
    const key = "oc_sk_976b407fd9f6_9cqK1JRFfJoKTsuigfxiRSpePoWSNyhP";
    const src = `EC-CRM_Test OPENCODE\n${key}`;

    const p = previewPromptText(src, cfg, external, ctx);
    expect(p.changed).toBe(true);
    expect(p.text).not.toContain(key);
    expect(p.classes.find((c) => c.dataClass === "secret")?.count).toBe(1);
    expect(p.hits.some((h) => h.dataClass === "secret" && h.kind === "secret:prefix")).toBe(true);

    expect(outbound(src)).not.toContain(key);
  });

  it("маскирует пароль после русской метки на следующей строке", () => {
    const password = "y1TDJI1lt7f1pHC";
    const src =
      "CRM:\nhttps://155.133.199.189.nip.io/app\n\n" +
      "Логин:\nadmin@example.com\nПароль:\n" +
      password;

    const p = previewPromptText(src, cfg, external, ctx);
    expect(p.changed).toBe(true);
    expect(p.text).not.toContain(password);
    expect(p.text).not.toContain("admin@example.com");
    expect(p.text).toContain("Пароль:");
    expect(p.classes.find((c) => c.dataClass === "secret")?.count).toBe(1);
    expect(p.classes.find((c) => c.dataClass === "pii")?.count).toBeGreaterThanOrEqual(1);

    const out = outbound(src);
    expect(out).not.toContain(password);
    expect(out).not.toContain("admin@example.com");
  });

  it("ловит и английскую метку Password: со значением на следующей строке", () => {
    const password = "hunter2-secret";
    const src = `Password:\n${password}`;
    const p = previewPromptText(src, cfg, external, ctx);
    expect(p.text).not.toContain(password);
    expect(p.classes.find((c) => c.dataClass === "secret")?.count).toBe(1);
  });

  it("обычный текст и русская проза рядом с меткой не маскируются", () => {
    const src = "Пароль:\nне хранится в этом файле\nПросто текст без секретов.";
    const p = previewPromptText(src, cfg, external, ctx);
    expect(p.text).toBe(src);
  });
});
