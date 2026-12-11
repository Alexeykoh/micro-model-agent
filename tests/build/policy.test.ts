import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bindPolicyFromManifest,
  getActiveManagedPolicy,
  managedConfigWriteRejection,
  loadManagedPolicyAtBoot,
  managedModelAllowed,
  managedToolVerdict,
  resetActiveManagedPolicy,
  resolvePolicyPackagePath,
  setActiveManagedPolicy,
  verifyPolicyPackage,
} from "../../src/modules/build";
import { canonicalJson } from "../../src/modules/build/revision";
import type { BuildManifest } from "../../src/modules/build/types";
import { DEFAULTS } from "../../src/config/defaults";
import { setConfigValue } from "../../src/config/registry";
import { applyManagedPolicyAtBoot } from "../../src/core/bootstrap/policy-phase";

/**
 * BC3 signed-remote: подпись Ed25519 над каноническим payload, TTL и привязка
 * к манифесту. Битый/просроченный/подменённый пакет — read-only + аудит.
 */
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-policy-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetActiveManagedPolicy();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface KeyPair {
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  publicPem: string;
}

function keys(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    workspace: "corp",
    expiresAt: "2099-01-01T00:00:00.000Z",
    tools: { allow: ["read_file", "write_file"], deny: ["bash"] },
    models: { allow: ["good/model"] },
    dlp: { mode: "strict" },
    limits: { rpm: 10 },
    ...overrides,
  };
}

function signed(packagePayload: Record<string, unknown>, key: KeyPair): Record<string, unknown> {
  const signature = sign(null, Buffer.from(canonicalJson(packagePayload)), key.privateKey);
  return { ...packagePayload, signature: signature.toString("base64") };
}

function manifest(ref: string): BuildManifest {
  return {
    edition: "e",
    version: "0.26.3",
    base: "core-v1",
    modules: { include: ["session", "execution"], exclude: [] },
    tools: { tags: [], deny: [] },
    plugins: { bundles: [], allowlist: [] },
    patches: [],
    surfaces: ["repl"],
    policy: { provider: "signed-remote", ref },
  };
}

describe("signed policy package", () => {
  it("accepts a valid Ed25519 package and exposes allow/deny", () => {
    const key = keys();
    const result = verifyPolicyPackage({ raw: signed(payload(), key), publicKeyPem: key.publicPem });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.policy.workspace).toBe("corp");
    expect(result.policy.toolsDeny).toEqual(["bash"]);
    expect(result.policy.toolsAllow).toEqual(["read_file", "write_file"]);
    expect(result.policy.modelsAllow).toEqual(["good/model"]);
    expect(result.policy.dlpMode).toBe("strict");
  });

  it("rejects an expired package", () => {
    const key = keys();
    const raw = signed(payload({ expiresAt: "2020-01-01T00:00:00.000Z" }), key);
    expect(verifyPolicyPackage({ raw, publicKeyPem: key.publicPem })).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects tampered payload (bad signature)", () => {
    const key = keys();
    const raw = signed(payload(), key);
    (raw.tools as Record<string, unknown>).deny = [];
    expect(verifyPolicyPackage({ raw, publicKeyPem: key.publicPem })).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("unknown key and missing key are read-only reasons, not success", () => {
    const key = keys();
    const other = keys();
    const raw = signed(payload(), key);
    expect(verifyPolicyPackage({ raw, publicKeyPem: other.publicPem })).toEqual({
      ok: false,
      reason: "bad-signature",
    });
    expect(verifyPolicyPackage({ raw })).toEqual({ ok: false, reason: "missing-key" });
  });
});

describe("policy binding and runtime decisions", () => {
  it("binds a valid package from the manifest ref", () => {
    const key = keys();
    const dir = tempDir();
    const path = join(dir, "policy.json");
    writeFileSync(path, JSON.stringify(signed(payload(), key)));
    const result = bindPolicyFromManifest(manifest("policy.json"), {
      projectDir: dir,
      publicKeyPem: key.publicPem,
    });
    expect(result.audit).toBeNull();
    expect(result.state?.mode).toBe("enforce");
    expect(getActiveManagedPolicy()?.toolsDeny).toEqual(["bash"]);
    expect(resolvePolicyPackagePath("policy.json", dir)).toBe(path);
  });

  it("tampered package downgrades to read-only with an audit signal", () => {
    const key = keys();
    const dir = tempDir();
    const path = join(dir, "policy.json");
    const raw = signed(payload(), key);
    raw.workspace = "other";
    writeFileSync(path, JSON.stringify(raw));
    const result = bindPolicyFromManifest(manifest("policy.json"), {
      projectDir: dir,
      publicKeyPem: key.publicPem,
    });
    expect(result.state?.mode).toBe("read-only");
    expect(result.audit).toMatchObject({ operation: "build.policy_verify", reason: "bad-signature" });
    expect(managedToolVerdict("bash")).toBeNull();
  });

  it("enforce: deny/allow and model allow; local config write cannot weaken it", () => {
    setActiveManagedPolicy({
      mode: "enforce",
      provider: "signed-remote",
      workspace: "corp",
      expiresAt: "2099-01-01T00:00:00.000Z",
      toolsAllow: ["read_file"],
      toolsDeny: ["bash"],
      modelsAllow: ["good/model"],
    });
    expect(managedToolVerdict("bash")).toBe("denied");
    expect(managedToolVerdict("write_file")).toBe("not-allowed");
    expect(managedToolVerdict("read_file")).toBeNull();
    expect(managedModelAllowed("good/model")).toBe(true);
    expect(managedModelAllowed("bad/model")).toBe(false);

    const config = structuredClone(DEFAULTS);
    const blocked = setConfigValue(config, "model", "bad/model");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("model-not-allowed");
    expect(setConfigValue(config, "model", "good/model").ok).toBe(true);
  });

  it("read-only blocks every config write", () => {
    setActiveManagedPolicy({
      mode: "read-only",
      provider: "signed-remote",
      reason: "expired",
      workspace: null,
      expiresAt: null,
      toolsAllow: null,
      toolsDeny: [],
      modelsAllow: null,
    });
    expect(managedConfigWriteRejection("contextWindow", "65536")).toBe("read-only");
    const config = structuredClone(DEFAULTS);
    expect(setConfigValue(config, "contextWindow", "65536").ok).toBe(false);
  });

  it("no policy leaves the default path unchanged", () => {
    resetActiveManagedPolicy();
    expect(getActiveManagedPolicy()).toBeNull();
    expect(managedToolVerdict("bash")).toBeNull();
    expect(managedModelAllowed("anything")).toBe(true);
    expect(managedConfigWriteRejection("model", "anything")).toBeNull();
  });
});

function bootProject(rawPolicy: Record<string, unknown>): string {
  const dir = tempDir();
  mkdirSync(join(dir, ".mma"), { recursive: true });
  writeFileSync(join(dir, ".mma", "policy.json"), JSON.stringify(rawPolicy));
  writeFileSync(
    join(dir, ".mma", "build.yaml"),
    [
      "edition: smoke",
      "version: 0.26.3",
      "base: core-v1",
      "modules: {include: [session, execution], exclude: []}",
      "tools: {tags: [], deny: []}",
      "plugins: {bundles: [], allowlist: []}",
      "surfaces: [repl]",
      "policy: {provider: signed-remote, ref: .mma/policy.json}",
      "patches: []",
    ].join("\n"),
  );
  return dir;
}

function silentLogger() {
  return { logSilent: vi.fn() } as unknown as Parameters<typeof applyManagedPolicyAtBoot>[0]["logger"];
}

describe("boot policy binding", () => {
  it("fails closed when the local model is outside models.allow", () => {
    const key = keys();
    const dir = bootProject(signed(payload(), key));
    process.env.MMA_POLICY_PUBLIC_KEY = key.publicPem;
    try {
      expect(() =>
        applyManagedPolicyAtBoot({
          configDir: dir,
          projectDir: dir,
          logger: silentLogger(),
          model: "bad/model",
        }),
      ).toThrow(/managed policy|политик/i);
    } finally {
      delete process.env.MMA_POLICY_PUBLIC_KEY;
    }
  });

  it("an invalid build manifest fails closed instead of behaving like 'no manifest'", () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".mma"), { recursive: true });
    // Нет обязательного `base`/`tools`/`plugins` — схема не нормализуется.
    writeFileSync(
      join(dir, ".mma", "build.yaml"),
      "edition: broken\nversion: 0.26.3\nsurfaces: [repl]\n",
    );
    const result = loadManagedPolicyAtBoot({ configDir: dir, projectDir: dir });
    expect(result.state?.mode).toBe("read-only");
    expect(result.audit).toMatchObject({
      operation: "build.policy_verify",
      reason: "invalid-package",
    });
    expect(getActiveManagedPolicy()?.mode).toBe("read-only");
  });

  it("a missing manifest still leaves the default path unchanged", () => {
    const dir = tempDir();
    const result = loadManagedPolicyAtBoot({ configDir: dir, projectDir: dir });
    expect(result).toEqual({ state: null, audit: null });
    expect(getActiveManagedPolicy()).toBeNull();
  });

  it("invalid package becomes read-only and leaves an audit entry", () => {
    const dir = bootProject({ version: 1, workspace: "x", signature: "bad" });
    const logger = silentLogger();
    process.env.MMA_POLICY_PUBLIC_KEY = keys().publicPem;
    try {
      applyManagedPolicyAtBoot({ configDir: dir, projectDir: dir, logger });
    } finally {
      delete process.env.MMA_POLICY_PUBLIC_KEY;
    }
    expect(getActiveManagedPolicy()?.mode).toBe("read-only");
    expect(logger.logSilent).toHaveBeenCalled();
  });
});

/** Проверка, что ключ в env действительно читается как PEM (smoke-уровень). */
describe("policy public key material", () => {
  it("exported public key parses as SPKI PEM", () => {
    const key = keys();
    expect(() => createPublicKey(key.publicPem)).not.toThrow();
  });
});
