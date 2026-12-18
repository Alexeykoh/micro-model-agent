import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCipheriv,
  createHmac,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { loadDomainFiles } from "../../src/config/domains";

const TEST_KEY = Buffer.from("test-key-32-bytes-long-1234567890", "utf8");
let dir: string;

function legacyEncryptString(plaintext: string, key: Buffer): string {
  const iv = randomBytes(16);
  const salt = randomBytes(16);
  const encKey = scryptSync(key, salt, 32);
  const hmacKey = scryptSync(key, Buffer.concat([salt, Buffer.from([1, 2, 3, 4])]), 32);
  const cipher = createCipheriv("aes-256-cbc", encKey, iv);
  let encrypted = cipher.update(plaintext, "utf8", "base64");
  encrypted += cipher.final("base64");
  const hmac = createHmac("sha256", hmacKey);
  hmac.update(iv);
  hmac.update(Buffer.from(encrypted, "base64"));
  return `${salt.toString("base64")}:${iv.toString("base64")}:${hmac.digest().toString("base64")}:${encrypted}`;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-v2-migrate-"));
  process.env.MMA_CONFIG_DIR = dir;
  writeFileSync(join(dir, ".encryption-key"), TEST_KEY.toString("base64"), "utf8");
  mkdirSync(join(dir, "config"), { recursive: true });
});

afterEach(() => {
  delete process.env.MMA_CONFIG_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("config domain encryption v2 migration", () => {
  it("decrypts legacy values and rewrites the domain file in v2 format", () => {
    const legacy = legacyEncryptString("sk-legacy-secret", TEST_KEY);
    const path = join(dir, "config", "provider.json");
    writeFileSync(
      path,
      JSON.stringify({
        provider: {
          active: "a",
          type: "openai-compat",
          entries: [{ type: "openai-compat", label: "a", apiKey: legacy }],
        },
      }),
      "utf8",
    );

    const loaded = loadDomainFiles(dir);
    expect(loaded?.provider?.entries?.[0]?.apiKey).toBe("sk-legacy-secret");

    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain(legacy);
    expect(raw).toContain("v2:");

    const again = loadDomainFiles(dir);
    expect(again?.provider?.entries?.[0]?.apiKey).toBe("sk-legacy-secret");
  });
});
