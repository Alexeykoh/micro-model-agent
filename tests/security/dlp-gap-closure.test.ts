/**
 * Закрытие пробелов DLP, найденных аудитом: буквенные пароли в secret-полях,
 * base64/hex любых форматов секретов, подписанные URL, новые префиксы токенов,
 * регистр Bearer, Unicode/массивы в field-aware, IBAN с пробелами, ложные
 * срабатывания адресов, границы телефонов, DN с экранированной запятой.
 */
import { describe, expect, it } from "vitest";
import { classify } from "../../src/modules/security/data-policy/classify";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { detectByPii, detectRfPii } from "../../src/modules/security/data-policy/detectors/pii";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";

const ctx: PolicyContext = {
  baseDir: "C:\\work\\proj",
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex" },
  workspaceRoots: [],
};

const cfg: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, pseudonymize: false };

function textOut(text: string, config: DataPolicyConfig = cfg): string {
  const guard = createGuard({
    config,
    target: { kind: "provider", trusted: false, host: "api.example.com" },
    ctx,
  });
  const r = guard.sanitizeChat([{ role: "user", content: text }]);
  return String((r.messages as Array<{ content: string }>)[0].content);
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const hex = (s: string): string => Buffer.from(s, "utf8").toString("hex");

describe("DLP: буквенные пароли в secret-полях", () => {
  const secrets = [
    '{"password":"CorrectHorseBatteryStaple"}',
    'password = "MySecretPass"',
    '{"password":"hunter"}',
    "password: MySecretPassword",
  ];
  for (const src of secrets) {
    it(`маскирует: ${src}`, () => {
      const out = textOut(src);
      expect(out).toContain("[SECRET]");
      expect(out).not.toMatch(/CorrectHorseBatteryStaple|MySecretPass|MySecretPassword|hunter/);
    });
  }

  for (const benign of [
    '{"password":"string"}',
    "const password = getPassword();",
    "if (password === confirmPassword) { return; }",
  ]) {
    it(`не маскирует benign: ${benign}`, () => {
      expect(textOut(benign)).toBe(benign);
    });
  }
});

describe("DLP: base64/hex для любых форматов секретов", () => {
  const secrets = [
    "AKIAIOSFODNN7EXAMPLE",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "postgres://admin:SuperSecret123@db.internal:5432/app",
    "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
    "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
    "password=hunter2",
  ];
  for (const secret of secrets) {
    it(`ловит ${secret.slice(0, 24)} в base64 и hex`, () => {
      for (const encoded of [b64(secret), hex(secret)]) {
        const found = classify(`blob ${encoded}`, ctx);
        expect(found.some((f) => f.kind === "encoded-secret"), encoded).toBe(true);
      }
    });
  }
});

describe("DLP: подписанные URL и новые токены", () => {
  it("маскирует Azure SAS и AWS presigned signature", () => {
    const azure =
      "https://acct.blob.core.windows.net/c/b?sv=2022-11-02&ss=b&srt=o&sp=r&sig=AbCdEf1234567890%2Bxyz%3D";
    const aws =
      "https://bucket.s3.amazonaws.com/file?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    for (const [url, sig] of [
      [azure, "AbCdEf1234567890%2Bxyz%3D"],
      [aws, "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"],
    ]) {
      const out = textOut(url);
      expect(out).not.toContain(sig);
      expect(out).toContain("[SECRET]");
      expect(out).toContain("=");
    }
    expect(textOut("https://example.com/file?sv=2022-11-02&sp=r")).toBe(
      "https://example.com/file?sv=2022-11-02&sp=r",
    );
    expect(textOut("https://example.com/file?sig=short")).toBe(
      "https://example.com/file?sig=short",
    );
  });

  const tokens = [
    "whsec_abcdefghijklmnopqrstuvwxyz012345",
    "xai-abcdefghijklmnopqrstuvwxyz0123456789",
    "gsk_abcdefghijklmnopqrstuvwxyz0123456789",
    "pplx-abcdefghijklmnopqrstuvwxyz0123456789",
    "dapi" + "1234567890abcdef1234567890abcdef",
    "ya29.a0AfH6SMBabcdefghijklmnopqrstuvwxyz0123456789",
    "AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ",
  ];
  for (const token of tokens) {
    it(`ловит префикс ${token.slice(0, 14)}`, () => {
      const out = textOut(`token ${token}`);
      expect(out).not.toContain(token);
      expect(out).toContain("[SECRET]");
    });
  }
  it("не трогает короткие похожие слова", () => {
    expect(textOut("xai-model whsec_short")).toBe("xai-model whsec_short");
  });
});

describe("DLP: Bearer не зависит от регистра и ловит короткие opaque-токены", () => {
  it("маскирует lowercase bearer и токен 14 символов", () => {
    const lower = "authorization: bearer abcdefghijklmnopqrstuvwxyz012345";
    expect(textOut(lower)).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(textOut(lower)).toContain("bearer");
    const short = "Authorization: Bearer abcdef12345678";
    expect(textOut(short)).not.toContain("abcdef12345678");
    expect(textOut(short)).toContain("Bearer");
  });
  it("не маскирует слово после Bearer", () => {
    expect(textOut("Authorization: Bearer authentication")).toBe(
      "Authorization: Bearer authentication",
    );
  });
});

describe("DLP: Unicode-ключи, апостроф и массивы в текстовом field-aware", () => {
  it("маскирует кириллический ключ из sensitiveFields", () => {
    const c = { ...cfg, sensitiveFields: ["фамилия"] };
    const out = textOut('{"фамилия":"Сидоров"}', c);
    expect(out).not.toContain("Сидоров");
    expect(out).toContain("фамилия");
  });

  it("маскирует значение с апострофом внутри двойных кавычек", () => {
    const out = textOut('{"lastName":"O\'Brien"}');
    expect(out).not.toContain("O'Brien");
    expect(out).toContain("lastName");
  });

  it("маскирует строковые элементы JSON-массива по имени поля", () => {
    const c = { ...cfg, sensitiveFields: ["employeeIds"] };
    const out = textOut('{"employeeIds":["EMP-1","EMP-2"],"note":"ok"}', c);
    expect(out).not.toContain("EMP-1");
    expect(out).not.toContain("EMP-2");
    expect(out).toContain('"note":"ok"');
  });
});

describe("DLP PII: IBAN, адреса, телефоны, DN", () => {
  it("ловит IBAN с пробелами", () => {
    const iban = "GB82 WEST 1234 5698 7654 32";
    const found = detectRfPii(`IBAN ${iban}`, []);
    expect(found.some((f) => f.kind === "iban")).toBe(true);
    expect(textOut(`IBAN ${iban}`)).not.toContain("GB82");
  });

  it("не считает адресом слова, оканчивающиеся на st./rd.", () => {
    expect(classify("see test. 12 in report", ctx).some((f) => f.kind === "address")).toBe(false);
    expect(classify("First. 5 items", ctx).some((f) => f.kind === "address")).toBe(false);
  });

  it("маскирует английский адрес с номером дома перед улицей", () => {
    const text = "221B Baker street 12";
    const hit = classify(text, ctx).find((f) => f.kind === "address");
    expect(hit).toBeDefined();
    expect(text.slice(hit?.start, hit?.end)).toContain("221B");
    expect(text.slice(hit?.start, hit?.end)).toContain("street");
  });

  it("не режет длинные числа и чужой код страны телефона", () => {
    expect(detectRfPii("order 890012345678", []).some((f) => f.kind === "ru-phone")).toBe(false);
    expect(detectByPii("+380501234567", []).some((f) => f.kind === "by-phone")).toBe(false);
    expect(detectByPii("+375 29 123-45-67", []).some((f) => f.kind === "by-phone")).toBe(true);
  });

  it("ловит DN с экранированной запятой целиком и SID в нижнем регистре", () => {
    const dn = "CN=Doe\\, John,OU=Users,DC=corp,DC=local";
    const found = classify(`member ${dn}`, ctx).find((f) => f.kind === "ad-dn");
    expect(found).toBeDefined();
    expect(`member ${dn}`.slice(found?.start, found?.end)).toBe(dn);
    const sid = "s-1-5-21-3623811015-3361044348-30300820-1013";
    expect(classify(`sid ${sid}`, ctx).some((f) => f.kind === "ad-sid")).toBe(true);
  });
});
