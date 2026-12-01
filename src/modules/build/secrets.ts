/**
 * DLP-проверка манифеста (INV-BC-6): секреты только ссылками на env/keychain,
 * PII в артефактах не допускается. Сообщения не печатают найденное значение.
 */
import type { BuildIssue, BuildManifest } from "./types";

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/,
];
const SECRET_KEY_PATTERN =
  /(^|\.)(apiKey|api_key|apikey|token|tokens|secret|password|authorization|webhookUrl|webhookSecret)$/i;
const SECRET_REFERENCE_PATTERN = /^(\$\{(?:env|keychain):[^}]+\}|(?:env|keychain|secret|ref):\/\/\S+)$/;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_PATTERN = /\+\d{1,3}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3}[\s-]?\d{2,4}\b/;

function walkStrings(
  value: unknown,
  path: string,
  visitor: (text: string, path: string) => void,
): void {
  if (typeof value === "string") {
    visitor(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      walkStrings(item, `${path}[${index}]`, visitor);
    });
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      walkStrings(item, path ? `${path}.${key}` : key, visitor);
    }
  }
}

function checkSecretValues(value: unknown, path: string, issues: BuildIssue[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      checkSecretValues(item, `${path}[${index}]`, issues);
    });
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const itemPath = `${path}.${key}`;
    if (SECRET_KEY_PATTERN.test(key)) {
      if (typeof item === "string" && item.trim() !== "" && !SECRET_REFERENCE_PATTERN.test(item)) {
        issues.push({
          code: "secret-in-manifest",
          path: itemPath,
          message: "secret value must be an env/keychain reference, not a literal",
        });
      }
      continue;
    }
    checkSecretValues(item, itemPath, issues);
  }
}

/** Добавляет secret/PII-issues; текст и значения в сообщения не попадают. */
export function checkSecretsAndPii(
  text: string,
  manifest: BuildManifest,
  issues: BuildIssue[],
): void {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(text)) {
      issues.push({
        code: "secret-in-manifest",
        path: "$",
        message: "manifest contains a secret-looking literal",
      });
      break;
    }
  }
  manifest.patches.forEach((layer, index) => {
    checkSecretValues(layer.values, `patches[${index}].values`, issues);
  });
  walkStrings(manifest, "$", (value, path) => {
    if (EMAIL_PATTERN.test(value) || PHONE_PATTERN.test(value)) {
      issues.push({
        code: "pii-in-manifest",
        path,
        message: "manifest contains a PII-looking literal",
      });
    }
  });
}
