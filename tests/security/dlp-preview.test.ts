import { describe, expect, it } from "vitest";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { previewPromptText } from "../../src/modules/security/data-policy/preview";
import type {
  DataPolicyConfig,
  EgressTarget,
} from "../../src/modules/security/data-policy/types";

const ctx: PolicyContext = {
  baseDir: "C:\\work\\proj",
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex", COMPUTERNAME: "DESKTOP-ABC123" },
  workspaceRoots: ["D:\\shared"],
};

const external: EgressTarget = { kind: "provider", trusted: false, host: "api.openai.com" };
const local: EgressTarget = { kind: "provider", trusted: true, host: "localhost" };

function config(over: Partial<DataPolicyConfig> = {}): DataPolicyConfig {
  return { ...DEFAULT_DATA_POLICY, ...over };
}

describe("DLP prompt preview", () => {
  it("маскирует PII и путь для внешнего провайдера без token id", () => {
    const text = "mail user@example.com open C:\\work\\proj\\src\\a.ts";
    const p = previewPromptText(text, config(), external, ctx);
    expect(p.enabled).toBe(true);
    expect(p.target).toEqual(external);
    expect(p.blocked).toBe(false);
    expect(p.changed).toBe(true);
    expect(p.total).toBe(2);
    expect(p.text).not.toContain("user@example.com");
    expect(p.text).not.toContain("C:\\work\\proj");
    expect(p.text).toContain("‹PII›");
    expect(p.text).toContain("src/a.ts");
    expect(JSON.stringify(p)).not.toMatch(/<(PATH|PII|SECRET|HOST|ENV|FILE):[0-9a-f]+>/i);
    const pii = p.hits.find((h) => h.dataClass === "pii");
    expect(pii).toMatchObject({ kind: "email", action: "redact", replacement: "‹PII›" });
    const cls = p.classes.find((c) => c.dataClass === "pii");
    expect(cls).toMatchObject({ enabled: true, action: "redact", count: 1 });
  });

  it("block-класс не бросает исключение и помечает отправку", () => {
    const cfg = config({ classActions: { pii: "block" } });
    const p = previewPromptText("mail user@example.com now", cfg, external, ctx);
    expect(p.blocked).toBe(true);
    expect(p.blockedClasses).toEqual(["pii"]);
    expect(p.hits[0]).toMatchObject({ action: "block", replacement: "[BLOCKED]" });
    expect(p.text).toBe("mail [BLOCKED] now");
    expect(p.classes.find((c) => c.dataClass === "pii")?.action).toBe("block");
  });

  it("режим audit перечисляет находки, но не меняет текст", () => {
    const p = previewPromptText("mail user@example.com", config({ mode: "audit" }), external, ctx);
    expect(p.audited).toBe(true);
    expect(p.changed).toBe(false);
    expect(p.text).toBe("mail user@example.com");
    expect(p.hits[0]).toMatchObject({ action: "audit", replacement: "‹PII›" });
  });

  it("доверенный провайдер получает пути как есть, секреты всё ещё скрыты", () => {
    const text = "open C:\\work\\proj\\src\\a.ts key sk-1234567890abcdefghijklmnop";
    const p = previewPromptText(text, config(), local, ctx);
    expect(p.text).toContain("C:\\work\\proj\\src\\a.ts");
    expect(p.classes.find((c) => c.dataClass === "path")?.enabled).toBe(false);
    expect(p.hits.some((h) => h.dataClass === "secret")).toBe(true);
    expect(p.text).not.toContain("sk-1234567890abcdefghijklmnop");
  });

  it("выключенный DLP возвращает текст без находок", () => {
    const text = "mail user@example.com";
    const p = previewPromptText(text, config({ enabled: false }), external, ctx);
    expect(p.enabled).toBe(false);
    expect(p.hits).toEqual([]);
    expect(p.text).toBe(text);
    expect(p.classes.every((c) => c.action === "allow" && !c.enabled)).toBe(true);
  });

  it("пустой промпт не падает и отдаёт политику", () => {
    const p = previewPromptText("", config(), external, ctx);
    expect(p.text).toBe("");
    expect(p.hits).toEqual([]);
    expect(p.classes).toHaveLength(6);
  });
});
