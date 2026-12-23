// Managed-policy gate on the real `mma model use` CLI path: a model outside
// `models.allow` is refused with a localized reason and a non-zero exit code.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson } from "../../src/modules/build/revision";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REPO_VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string }).version;
const DEFAULT_MODEL = "qwen/qwen3.5-9b";
const dirs: string[] = [];

function makeProject(): { dir: string; publicKeyPem: string } {
  const dir = mkdtempSync(join(tmpdir(), "mma-model-policy-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".mma"), { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const payload = {
    version: 1,
    workspace: "corp",
    expiresAt: "2099-01-01T00:00:00.000Z",
    tools: { allow: [], deny: [] },
    models: { allow: [DEFAULT_MODEL] },
    dlp: { mode: "strict" },
  };
  const signature = sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString("base64");
  writeFileSync(join(dir, ".mma", "policy.json"), JSON.stringify({ ...payload, signature }));
  writeFileSync(
    join(dir, ".mma", "build.yaml"),
    [
      "edition: smoke",
      `version: ${REPO_VERSION}`,
      "base: core-v1",
      "modules: {include: [session, execution], exclude: []}",
      "tools: {tags: [], deny: []}",
      "plugins: {bundles: [], allowlist: []}",
      "surfaces: [repl]",
      "policy: {provider: signed-remote, ref: .mma/policy.json}",
      "patches: []",
    ].join("\n"),
  );
  return { dir, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

function runCli(dir: string, publicKeyPem: string, locale: string, keyOverride?: string) {
  const r = spawnSync(process.execPath, ["run", join(REPO_ROOT, "src", "cli", "main.ts"), "model", "use", "bad/model"], {
    cwd: dir,
    env: {
      ...process.env,
      MMA_CONFIG_DIR: dir,
      MMA_MODEL: DEFAULT_MODEL,
      MMA_POLICY_PUBLIC_KEY: keyOverride ?? publicKeyPem,
      MMA_LOCALE: locale,
      MMA_LSP_OFFLINE: "1",
    },
    encoding: "utf8",
    timeout: 90_000,
  });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("mma model use under managed policy", () => {
  // Подпроцесс bun под полной сюитой выходит за дефолтные 5 с теста.
  it("refuses a denied model with the localized reason (en)", { timeout: 30000 }, () => {
    const { dir, publicKeyPem } = makeProject();
    const out = runCli(dir, publicKeyPem, "en");
    expect(out.status, `${out.stdout}\n${out.stderr}`).toBe(1);
    expect(out.stderr).toContain("Model 'bad/model' is not allowed by managed policy (not-allowed)");
    expect(out.stdout).not.toContain("Model set");
  });

  it("uses the ru dictionary for the same rejection", { timeout: 30000 }, () => {
    const { dir, publicKeyPem } = makeProject();
    const out = runCli(dir, publicKeyPem, "ru");
    expect(out.status, `${out.stdout}\n${out.stderr}`).toBe(1);
    expect(out.stderr).toContain("не разрешена управляемой политикой (not-allowed)");
  });

  it("refuses the write when a tampered policy degrades to read-only", { timeout: 30000 }, () => {
    const { dir, publicKeyPem } = makeProject();
    // Wrong public key: the signed policy cannot be verified, so the runtime
    // must degrade to read-only and reject every config write.
    const wrongKey = generateKeyPairSync("ed25519").publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    const out = runCli(dir, publicKeyPem, "en", wrongKey);
    expect(out.status, `${out.stdout}\n${out.stderr}`).toBe(1);
    expect(out.stderr).toContain("(read-only)");
    expect(out.stdout).not.toContain("Model set");
  });
});
