import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Гейт: `TODO`/`FIXME`/`XXX` в `src/` — не «оставим на потом», а либо живой долг
 * с записью в реестре, либо объявленное исключение с причиной.
 *
 * Правило 8 `AGENTS.md` (pay-once) требует `DEBT(<id>)` для осознанно отложенного.
 * Комментарий без токена невидим для `debt-register.test.ts`, поэтому такой
 * маркер — дефект процесса, а не экономия. Гейт ловит его в точке появления.
 *
 * Эвристика построчная: `TODO` в тексте инструкции модели (`prompts.ts`) — не
 * задача, а часть промпта, поэтому файл объявлен в allowlist с причиной.
 */

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const SRC = join(REPO_ROOT, "src");
const REGISTER = join(REPO_ROOT, "docs", "agents", "debt.md");
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const FILE_RE = /\.tsx?$/;
const TODO_RE = /\b(?:TODO|FIXME|XXX)\b/;
const DEBT_TOKEN_RE = /DEBT\(([a-z0-9-]+)\)/;
/** Строка таблицы реестра: `| \`id\` | … |`. */
const REGISTER_ROW_RE = /^\|\s*`([a-z0-9-]+)`\s*\|/;

/** Живые id из таблицы долгов (без импорта теста-гварда: его describe не должен бежать дважды). */
function registerIds(md: string): Set<string> {
  const ids = new Set<string>();
  for (const line of md.split(/\r?\n/)) {
    const m = REGISTER_ROW_RE.exec(line);
    if (m) ids.add(m[1]);
  }
  return ids;
}

/** Файлы, где маркер — часть текста, а не отложенная работа. */
export const TODO_ALLOWLIST: Record<string, string> = {
  "src/modules/onboarding/prompts.ts":
    "«TODO:» — часть инструкции модели: непроверенные факты в AGENTS.md помечать так, а не выдавать за истину",
};

function walk(dir: string, files: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), files);
      continue;
    }
    if (entry.isFile() && FILE_RE.test(entry.name)) files.push(join(dir, entry.name));
  }
}

/** Строки с `TODO`/`FIXME`/`XXX`, у которых нет живого `DEBT(id)` и нет исключения. */
export function findUntrackedTodos(
  files: { path: string; text: string }[],
  debtIds: Set<string>,
): string[] {
  const found: string[] = [];
  for (const file of files) {
    const allowed = file.path in TODO_ALLOWLIST;
    file.text.split(/\r?\n/).forEach((line, i) => {
      if (!TODO_RE.test(line)) return;
      const debt = DEBT_TOKEN_RE.exec(line);
      if (debt && debtIds.has(debt[1])) return;
      if (allowed) return;
      found.push(`${file.path}:${i + 1}: ${line.trim()}`);
    });
  }
  return found;
}

describe("gate: TODOs are tracked as debt or declared (rule 8)", () => {
  const scan = (): { files: { path: string; text: string }[]; debtIds: Set<string> } => {
    const paths: string[] = [];
    walk(SRC, paths);
    return {
      files: paths.map((f) => ({
        path: relative(REPO_ROOT, f).replace(/\\/g, "/"),
        text: readFileSync(f, "utf-8"),
      })),
      debtIds: registerIds(readFileSync(REGISTER, "utf-8")),
    };
  };

  it("scans the source tree (not vacuous)", () => {
    expect(scan().files.length).toBeGreaterThan(100);
  });

  it("every TODO/FIXME/XXX in src/ is a live DEBT or an allowlisted exception", () => {
    const { files, debtIds } = scan();
    const untracked = findUntrackedTodos(files, debtIds);
    expect(
      untracked,
      "Маркер без трекинга. Заведи `DEBT(<id>)` с записью в docs/agents/debt.md, " +
        `убери маркер или объяви файл в TODO_ALLOWLIST с причиной:\n${untracked.join("\n")}`,
    ).toEqual([]);
  });

  it("flags an untracked TODO and accepts a live debt marker (positive control)", () => {
    const debtIds = new Set(["known-debt"]);
    const fixture = [
      { path: "src/a.ts", text: "// TODO: fix this later\n" },
      { path: "src/b.ts", text: "// TODO: defer — DEBT(known-debt)\n" },
      { path: "src/c.ts", text: "// TODO: defer — DEBT(unknown-debt)\n" },
    ];
    expect(findUntrackedTodos(fixture, debtIds)).toEqual([
      "src/a.ts:1: // TODO: fix this later",
      "src/c.ts:1: // TODO: defer — DEBT(unknown-debt)",
    ]);
  });

  it("every allowlisted file still carries a TODO marker (no stale exception)", () => {
    const { files } = scan();
    const texts = new Map(files.map((f) => [f.path, f.text] as const));
    const stale = Object.keys(TODO_ALLOWLIST).filter((path) => {
      const text = texts.get(path);
      return text === undefined || !TODO_RE.test(text);
    });
    expect(stale, `Allowlist объявляет файл без маркера: ${stale.join(", ")}`).toEqual([]);
  });
});
