import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evidenceQueryTool } from "../../src/tools/evidence-query";

/**
 * Границы Evidence Handle (INV-EH-5, INV-3/4, INV-9/10):
 * модуль говорит с ядром только через `src/core/api/`, тул — тонкая обёртка
 * над портом и не знает о внутреннем устройстве модуля, декларация security
 * обязательна (enforcement живёт в ToolExecutor, не в хендлере).
 */
const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const EVIDENCE_DIR = join(REPO_ROOT, "src", "modules", "evidence");
const TOOL_FILE = join(REPO_ROOT, "src", "tools", "evidence-query.ts");
const IMPORT_RE = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Все спецификаторы импорта файла (относительные — привязаны к файлу). */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf-8");
  const specs: string[] = [];
  IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMPORT_RE.exec(text)) !== null) {
    const spec = match[1] ?? "";
    specs.push(spec.startsWith(".") ? normalize(join(dirname(file), spec)).replace(/\\/g, "/") : spec);
  }
  return specs;
}

function repoPath(abs: string): string {
  return relative(REPO_ROOT, abs).replace(/\\/g, "/");
}

describe("architecture: evidence boundaries", () => {
  it("модуль evidence импортирует ядро только через src/core/api/", () => {
    const offenders: string[] = [];
    for (const file of tsFiles(EVIDENCE_DIR)) {
      for (const spec of importsOf(file)) {
        if (spec.startsWith("src/core/") && !spec.startsWith("src/core/api/")) {
          offenders.push(`${repoPath(file)}: ${spec}`);
        }
      }
    }
    expect(offenders, `Module reached into core internals (INV-3):\n${offenders.join("\n")}`).toEqual([]);
  });

  it("тул evidence_query не импортирует modules/evidence/*", () => {
    const offenders = importsOf(TOOL_FILE).filter((spec) => spec.includes("modules/evidence/"));
    expect(offenders, `Tool must talk to the core port only:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("тул evidence_query объявляет security.caps", () => {
    expect(evidenceQueryTool.security).toBeDefined();
    expect(evidenceQueryTool.security.caps.length).toBeGreaterThan(0);
    expect(evidenceQueryTool.security.caps).toContainEqual({ mem: true });
  });
});
