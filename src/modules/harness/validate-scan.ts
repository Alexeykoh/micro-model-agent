// Сканеры источников для `harness validate` (H18.4): секреты и markdown-ссылки.
// Вынесено из `validate-types.ts` (правило ≤300 строк); функций записи нет.
import { isAbsolute, resolve } from "node:path";
import { issue, type HarnessIssue } from "./validate-types";

/** Секреты, которые не должны попадать в always-on источники. */
const SECRET_PATTERNS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /\bpxt_[A-Za-z0-9]{8,}\b/, label: "pxt_ token" },
  { re: /\bsk-[A-Za-z0-9_-]{16,}\b/, label: "sk- API key" },
  { re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, label: "private key" },
];

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** Номер первой строки, где встречается фрагмент (для `file:line`). */
function lineOf(content: string, needle: string): number | undefined {
  const index = content.indexOf(needle);
  if (index < 0) return undefined;
  return content.slice(0, index).split(/\r?\n/).length;
}

export function secretIssues(file: string, content: string): HarnessIssue[] {
  const found: HarnessIssue[] = [];
  for (const { re, label } of SECRET_PATTERNS) {
    const match = re.exec(content);
    if (!match) continue;
    found.push(
      issue(
        file,
        lineOf(content, match[0]),
        `secret detected: ${label}`,
        "remove the secret and load it from config/env instead",
        "cli.harness.validate.fix_secret",
        "cli.harness.validate.fix_remove_secret",
        { label },
      ),
    );
  }
  return found;
}

function isExternalTarget(target: string): boolean {
  return (
    /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target) ||
    /^(?:https?|mailto|tel|data):/i.test(target) ||
    target.startsWith("#") ||
    target.startsWith("/") ||
    target.startsWith("~") ||
    /[{}<>*|]/.test(target)
  );
}

/**
 * Локальные markdown-ссылки с номерами строк. Ссылки внутри fenced code
 * (``` / ~~~) — примеры, а не адреса источников: их не проверяем.
 */
function localLinks(content: string): Array<{ target: string; line: number }> {
  const out: Array<{ target: string; line: number }> = [];
  let fenced = false;
  content.split(/\r?\n/).forEach((text, index) => {
    const trimmed = text.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    LINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LINK_RE.exec(text)) !== null) {
      const target = match[1];
      if (!isExternalTarget(target)) out.push({ target, line: index + 1 });
    }
  });
  return out;
}

/** Каталог файла без `node:path.dirname` (нормализует `\` и `/`). */
function dirnameOf(file: string): string {
  const normalized = file.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "." : normalized.slice(0, index);
}

function linkExists(
  target: string,
  file: string,
  baseDir: string | undefined,
  exists: (path: string) => boolean,
): boolean {
  let clean = target.split("#")[0] ?? "";
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Битый percent-encoding — проверяем как есть, это не наша ошибка.
  }
  if (!clean) return true;
  const candidates = isAbsolute(clean)
    ? [clean]
    : [resolve(dirnameOf(file), clean), ...(baseDir ? [resolve(baseDir, clean)] : [])];
  return candidates.some((candidate) => exists(candidate));
}

export function linkIssues(
  file: string,
  content: string,
  baseDir: string | undefined,
  exists: (path: string) => boolean,
): HarnessIssue[] {
  const issues: HarnessIssue[] = [];
  for (const link of localLinks(content)) {
    if (linkExists(link.target, file, baseDir, exists)) continue;
    issues.push(
      issue(
        file,
        link.line,
        `link target not found: ${link.target}`,
        "create the file or fix the link",
        "cli.harness.validate.fix_missing_link",
        "cli.harness.validate.fix_fix_link",
        { target: link.target },
      ),
    );
  }
  return issues;
}
