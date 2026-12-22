/**
 * DLP: AD-поля/значения и популярные чувствительные форматы (приватные ключи,
 * Basic-аутентификация, connection string, облачные токены/вебхуки, NTLM-хэши,
 * US SSN). Проверяем и редакцию egress, и benign-контроль на ложные маски.
 */
import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { detectPii } from "../../src/modules/security/data-policy/detectors/pii";
import { detectSecrets } from "../../src/modules/security/data-policy/detectors/secrets";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";

const ctx: PolicyContext = {
  baseDir: "C:\\work\\proj",
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex" },
};

const config: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, pseudonymize: false };

function guard(trusted = false) {
  return createGuard({
    config,
    target: { kind: "provider", trusted, host: trusted ? "localhost" : "api.example.com" },
    ctx,
  });
}

function textOut(text: string, trusted = false): string {
  const r = guard(trusted).sanitizeChat([{ role: "user", content: text }]);
  return String((r.messages as Array<{ content: string }>)[0].content);
}

describe("DLP: AD-поля в структурах (field-aware)", () => {
  const ad = {
    sAMAccountName: "jdoe",
    userPrincipalName: "jdoe@corp.local",
    distinguishedName: "CN=Jane Doe,OU=Users,DC=corp,DC=local",
    objectSid: "S-1-5-21-3623811015-3361044348-30300820-1013",
    objectGUID: "9f1c0a52-4d3e-4c1b-9a77-2f8e6d1b3c44",
    displayName: "Jane Doe",
    mailNickname: "jdoe",
    memberOf: "CN=Domain Admins,CN=Users,DC=corp,DC=local",
    employeeNumber: "EMP-1042",
    userPassword: "Secret12345",
    "ms-Mcs-AdmPwd": "LapsPass98765",
    notes: "hello world",
  };

  it("внешнему: значения AD-полей и AD-секреты скрыты, ключи на месте", () => {
    const r = guard().filterClient(ad) as Record<string, unknown>;
    const json = JSON.stringify(r);
    for (const key of Object.keys(ad)) expect(r).toHaveProperty(key);
    for (const raw of [
      "jdoe",
      "jdoe@corp.local",
      "Jane Doe",
      "S-1-5-21-3623811015-3361044348-30300820-1013",
      "9f1c0a52-4d3e-4c1b-9a77-2f8e6d1b3c44",
      "Domain Admins",
      "EMP-1042",
      "Secret12345",
      "LapsPass98765",
    ]) {
      expect(json).not.toContain(raw);
    }
    expect(r.userPassword).toBe("[SECRET]");
    expect(r["ms-Mcs-AdmPwd"]).toBe("[SECRET]");
    expect(r.notes).toBe("hello world");
  });

  it("локальному: PII-поля видны, AD-секреты всё равно скрыты", () => {
    const r = guard(true).filterClient(ad) as Record<string, unknown>;
    expect(r.sAMAccountName).toBe("jdoe");
    expect(r.distinguishedName).toBe(ad.distinguishedName);
    expect(r.userPassword).toBe("[SECRET]");
    expect(r["ms-Mcs-AdmPwd"]).toBe("[SECRET]");
  });
});

describe("DLP: AD-выгрузка текстом (LDIF/YAML/PowerShell)", () => {
  it("пары key: value без кавычек маскируются по имени поля", () => {
    const text = [
      "dn: CN=Jane Doe,OU=Users,DC=corp,DC=local",
      "sAMAccountName: jdoe",
      "userPrincipalName: jdoe@corp.local",
      "userPassword: Secret12345",
      "ms-Mcs-AdmPwd: LapsPass98765",
      "objectSid: S-1-5-21-3623811015-3361044348-30300820-1013",
      "description: ordinary value",
    ].join("\n");
    const out = textOut(text);
    for (const raw of ["Jane Doe", "jdoe", "corp.local", "Secret12345", "LapsPass98765", "3623811015"]) {
      expect(out).not.toContain(raw);
    }
    expect(out).toContain("sAMAccountName:");
    expect(out).toContain("description: ordinary value");
  });

  it("YAML: userName/password скрыты, обычные поля не тронуты", () => {
    const out = textOut("userName: alice\npassword: hunter2\nrole: user\nhost: db.local\n");
    expect(out).not.toContain("alice");
    expect(out).not.toContain("hunter2");
    expect(out).toContain("role: user");
    expect(out).toContain("host: db.local");
  });

  it("код с типами и выражениями не принимается за литерал", () => {
    const src = [
      "interface User {",
      "  userName: string;",
      "  password: string;",
      "  email: user.email,",
      "}",
    ].join("\n");
    expect(textOut(src)).toBe(src);
  });
});

describe("DLP: AD-значения без имени поля", () => {
  it("ловит SID и distinguishedName", () => {
    const sid = detectPii("учётка S-1-5-21-3623811015-3361044348-30300820-1013", []);
    expect(sid.some((f) => f.kind === "ad-sid")).toBe(true);
    const dn = detectPii("CN=Jane Doe,OU=Managers,OU=Users,DC=example,DC=com", []);
    expect(dn.some((f) => f.kind === "ad-dn")).toBe(true);
    expect(textOut("member CN=Jane Doe,OU=Users,DC=corp,DC=local")).not.toContain("Jane Doe");
  });

  it("одиночный RDN и обрывок SID — не находка", () => {
    expect(detectPii("CN=Jane Doe", []).some((f) => f.kind === "ad-dn")).toBe(false);
    expect(detectPii("S-1-5", []).some((f) => f.kind === "ad-sid")).toBe(false);
    // CN= как имя поля всё равно маскируется field-aware-слоем.
    expect(textOut("CN=Jane Doe")).toBe("CN=[PII]");
  });
});

describe("DLP: новые форматы секретов", () => {
  const cases: Array<[string, string, string]> = [
    [
      "private-key",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAx1234567890abcdef\n-----END RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA",
    ],
    ["private-key-header", "-----BEGIN OPENSSH PRIVATE KEY-----", "OPENSSH PRIVATE KEY"],
    ["basic-auth", "Authorization: Basic dXNlcjpwYXNzMTIz", "dXNlcjpwYXNzMTIz"],
    ["connection-uri", "postgres://admin:SuperSecret123@db.internal:5432/app", "SuperSecret123"],
    ["slack-webhook", ["https://hooks.", "slack.com/services/", "T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX"].join(""), "hooks.slack.com"],
    ["discord-webhook", "https://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyzABCDEF", "abcdefghijklmnopqrstuvwxyz"],
    ["google-api-key", "key AIzaSyA1234567890abcdefghijklmnopqrstuv", "AIzaSyA1234567890"],
    ["gitlab-token", "glpat-abcdefghij0123456789", "glpat-abcdefghij0123456789"],
    ["npm-token", "npm_abcdefghijklmnopqrstuvwxyz0123456789", "npm_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["hf-token", "hf_abcdefghij0123456789abcdefghij", "hf_abcdefghij0123456789abcdefghij"],
    ["stripe-live", "sk_live_abcdefghij0123456789", "sk_live_abcdefghij0123456789"],
    [
      "sendgrid",
      "SG." + "abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
      "SG." + "abcdefghijklmnopqrstuv",
    ],
    ["aws-key-id", "AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    ["telegram-bot", "123456789:AAHabcdefghijklmnopqrstuvwxyz0123456", "123456789:AAH"],
    [
      "ntlm-dump",
      "Administrator:500:aad3b435b51404eeaad3b435b51404ee:31d6cfe0d16ae931b73c59d7e0c089c0:::",
      "31d6cfe0d16ae931b73c59d7e0c089c0",
    ],
    ["azure-account-key", "AccountKey=Sup3rS3cretKeyValue1234567890==;EndpointSuffix=core.windows.net", "Sup3rS3cretKeyValue1234567890"],
  ];

  for (const [name, input, leaked] of cases) {
    it(`маскирует даже для локального провайдера: ${name}`, () => {
      const out = textOut(input, true);
      expect(out).not.toContain(leaked);
      expect(out).toContain("[SECRET]");
    });
  }

  it("структура вокруг секрета сохраняется", () => {
    expect(textOut("postgres://admin:SuperSecret123@db.internal:5432/app", true)).toBe(
      "postgres://admin:[SECRET]@db.internal:5432/app",
    );
    const ntlm = textOut(
      "Administrator:500:aad3b435b51404eeaad3b435b51404ee:31d6cfe0d16ae931b73c59d7e0c089c0:::",
      true,
    );
    expect(ntlm.startsWith("Administrator:500:")).toBe(true);
    expect(ntlm.endsWith(":::")).toBe(true);
  });
});

describe("DLP: US SSN", () => {
  it("ловит валидный формат и отсекает недействительные", () => {
    expect(detectPii("SSN 123-45-6789", []).some((f) => f.kind === "us-ssn")).toBe(true);
    for (const bad of ["000-12-3456", "666-12-3456", "900-12-3456", "123-00-4567", "123-45-0000"]) {
      expect(detectPii(bad, []).some((f) => f.kind === "us-ssn")).toBe(false);
    }
  });
});

describe("DLP: benign-контроль (новые правила не ломают обычный текст)", () => {
  const benign = [
    "const token = jwt.sign(payload, key);",
    "if (password === confirmPassword) { return; }",
    "const url = 'https://example.com/docs/guide';",
    "postgres://localhost/app",
    "release 2026-11-02, version 1.2.3",
    "OU=Servers",
  ];

  for (const src of benign) {
    it(`не маскирует: ${src.slice(0, 48)}`, () => {
      expect(textOut(src)).toBe(src);
    });
  }

  it("detectSecrets не трогает обычный код и URL", () => {
    expect(detectSecrets("const url = 'https://example.com/docs/guide';")).toEqual([]);
    expect(detectSecrets("if (password === confirmPassword) return;")).toEqual([]);
  });
});
