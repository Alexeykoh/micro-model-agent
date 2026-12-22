/**
 * Закрытие остаточных рисков DLP: короткие пароли без кавычек, AD down-level
 * logon/UPN/GUID, большие и PGP-приватные ключи, URI без логина, сетевые
 * идентификаторы и крипто-кошельки; плюс benign-контроль на ложные маски.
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

function textOut(text: string, trusted = false): string {
  const guard = createGuard({
    config,
    target: { kind: "provider", trusted, host: trusted ? "localhost" : "api.example.com" },
    ctx,
  });
  const r = guard.sanitizeChat([{ role: "user", content: text }]);
  return String((r.messages as Array<{ content: string }>)[0].content);
}

describe("DLP: короткие пароли/секреты без кавычек", () => {
  const cases: Array<[string, string, string]> = [
    ["password=hunter2", "hunter2", "password=[SECRET]"],
    ["password=secret123", "secret123", "password=[SECRET]"],
    ["password=mysecret", "mysecret", "password=[SECRET]"],
    ["userPassword=Passw0rd", "Passw0rd", "userPassword=[SECRET]"],
    ["LAPS password: hunter2", "hunter2", "password: [SECRET]"],
    ["token=abc12345", "abc12345", "token=[SECRET]"],
    ["api_key=S3cr3tKey", "S3cr3tKey", "api_key=[SECRET]"],
    ["access_token=live12345", "live12345", "access_token=[SECRET]"],
    ["password: 'hunter2'", "hunter2", "password: '[SECRET]'"],
  ];

  for (const [input, secret, expected] of cases) {
    it(`маскирует: ${input}`, () => {
      const out = textOut(input, true);
      expect(out).not.toContain(secret);
      expect(out).toContain(expected);
    });
  }

  it("YAML-строка с паролем из букв маскируется", () => {
    const out = textOut("password: mysecret\n");
    expect(out).toBe("password: [SECRET]\n");
  });

  it("env-строка с коротким значением маскируется", () => {
    const out = textOut("DB_PASSWORD=hunter2\n");
    expect(out).toBe("DB_PASSWORD=[SECRET]\n");
  });

  const benign = [
    "if (password === confirmPassword) { login(); }",
    "const token = jwt.sign(payload, key);",
    "password = process.env.PASSWORD",
    "const password = getPassword();",
    "userPassword = this.password;",
    "token = someConfigValue;",
    "secret: process.env.CLIENT_SECRET,",
  ];

  for (const src of benign) {
    it(`не маскирует код: ${src}`, () => {
      expect(textOut(src)).toBe(src);
    });
  }

  it("detectSecrets не считает код секретом", () => {
    for (const src of benign) expect(detectSecrets(src)).toEqual([]);
  });
});

describe("DLP: AD down-level logon, UPN без TLD, GUID", () => {
  it("ловит CORP\\jdoe, FQDN-домен и составной NETBIOS", () => {
    for (const raw of ["CORP\\jdoe", "contoso.local\\jsmith", "CORP-01\\svc_app"]) {
      const found = detectPii(raw, []);
      expect(found.some((f) => f.kind === "ad-account"), raw).toBe(true);
      expect(textOut(raw)).not.toContain(raw);
    }
  });

  it("не путает с путями, модулями и дисками", () => {
    for (const benign of [
      "src\\file.ts",
      "docs\\guide.md",
      "lib\\utils.js",
      "foo\\bar",
      "C:\\Users\\alex",
      "node_modules\\pkg\\index.js",
    ]) {
      expect(detectPii(benign, []).some((f) => f.kind === "ad-account"), benign).toBe(false);
    }
    // Абсолютный путь маскируется path-детектором как `[PATH]`, но не как AD-учётка.
    expect(textOut("src\\file.ts")).toBe("src\\file.ts");
  });

  it("ловит UPN без TLD, но не трогает обычный e-mail", () => {
    const upn = detectPii("jdoe@corp", []);
    expect(upn.some((f) => f.kind === "ad-upn")).toBe(true);
    expect(textOut("jdoe@corp")).not.toContain("jdoe");
    const mail = detectPii("jdoe@corp.local", []);
    expect(mail.some((f) => f.kind === "ad-upn")).toBe(false);
    expect(mail.some((f) => f.kind === "email")).toBe(true);
  });

  it("ловит GUID после метки objectGUID/GUID, но не свободный UUID", () => {
    const guid = "9f1c0a52-4d3e-4c1b-9a77-2f8e6d1b3c44";
    const labeled = textOut(`objectGUID: ${guid}`);
    expect(labeled).toContain("objectGUID:");
    expect(labeled).not.toContain(guid);
    expect(detectPii(`guid=${guid}`, []).some((f) => f.kind === "ad-guid")).toBe(true);
    const free = `id ${guid} here`;
    expect(textOut(free)).toBe(free);
  });

  it("строки AD-выгрузки с = маскируются", () => {
    for (const [input, secret] of [
      ["sAMAccountName=jdoe", "jdoe"],
      ["objectGUID=9f1c0a52-4d3e-4c1b-9a77-2f8e6d1b3c44", "9f1c0a52"],
      ["SAM_ACCOUNT_NAME=jdoe", "jdoe"],
    ] as Array<[string, string]>) {
      expect(textOut(input), input).not.toContain(secret);
    }
  });

  it("присваивание переменной в коде не маскируется как PII", () => {
    const src = "userName = alice;\nemail = user.email;\n";
    expect(textOut(src)).toBe(src);
  });
});

describe("DLP: приватные ключи и URI без логина", () => {
  it("маскирует ключ больше 16 КБ целиком", () => {
    const body = "A".repeat(20_000);
    const input = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;
    const out = textOut(input, true);
    expect(out).toBe("[SECRET]");
  });

  it("маскирует PGP PRIVATE KEY BLOCK", () => {
    const input = "-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2\n\nlQOYBF1234567890abcdef\n-----END PGP PRIVATE KEY BLOCK-----";
    const out = textOut(input, true);
    expect(out).toBe("[SECRET]");
  });

  it("маскирует пароль в redis://:pass@host без логина", () => {
    const out = textOut("redis://:SuperSecret123@cache.internal:6379/0", true);
    expect(out).toBe("redis://:[SECRET]@cache.internal:6379/0");
  });
});

describe("DLP: сетевые идентификаторы и крипто-кошельки", () => {
  it("ловит валидные IPv4 и не трогает служебные/битые", () => {
    for (const ip of ["10.20.30.40", "192.168.1.100", "8.8.8.8"]) {
      expect(detectPii(`host ${ip}`, []).some((f) => f.kind === "ipv4" && f.dataClass === "pii"), ip).toBe(true);
    }
    for (const benign of ["127.0.0.1", "0.0.0.0", "255.255.255.255", "999.1.2.3", "1.2.3", "01.2.3.4"]) {
      expect(detectPii(`host ${benign}`, []).some((f) => f.kind === "ipv4"), benign).toBe(false);
    }
  });

  it("ловит IPv4 внутри URL (утечка внутреннего адреса)", () => {
    expect(textOut("http://10.20.30.40/admin")).toBe("http://[PII]/admin");
  });

  it("ловит MAC и отсекает нулевой/широковещательный", () => {
    expect(detectPii("mac 00:1A:2B:3C:4D:5E", []).some((f) => f.kind === "mac-address")).toBe(true);
    expect(textOut("mac 00-1A-2B-3C-4D-5E")).not.toContain("00-1A");
    for (const bad of ["00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "12:34:56:78:9a"]) {
      expect(detectPii(bad, []).some((f) => f.kind === "mac-address"), bad).toBe(false);
    }
  });

  it("ловит ETH и BTC-адреса; невалидная контрольная сумма BTC отсекается", () => {
    const eth = "0x52908400098527886E0F7030069857D2E4169EE7";
    expect(detectPii(`wallet ${eth}`, []).some((f) => f.kind === "crypto-wallet")).toBe(true);
    expect(textOut(`wallet ${eth}`)).not.toContain(eth);

    const btcBech = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
    expect(detectPii(`wallet ${btcBech}`, []).some((f) => f.kind === "crypto-wallet")).toBe(true);
    expect(textOut(`wallet ${btcBech}`)).not.toContain(btcBech);
    expect(detectPii("bc1QW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", []).some((f) => f.kind === "crypto-wallet")).toBe(false);

    const btcLegacy = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
    expect(detectPii(`wallet ${btcLegacy}`, []).some((f) => f.kind === "crypto-wallet")).toBe(true);
    const badChecksum = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb";
    expect(detectPii(`wallet ${badChecksum}`, []).some((f) => f.kind === "crypto-wallet")).toBe(false);
  });
});
