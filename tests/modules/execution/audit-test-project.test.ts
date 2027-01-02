/**
 * Регресс GYM-RAT: тест лежит в `backend/app/tests`, манифест — в `backend/`,
 * а финальный аудит резолвил команду от корня workspace и запускал `bun test`
 * (0 test files → ложный failed → retract готовой задачи).
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, parse } from "path";
import {
  detectTestCommand,
  resolveTestProject,
} from "../../../src/modules/execution/audit-runners";

let dirs: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-audit-project-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("audit test project resolution", () => {
  it("finds a nested Python project by the test file's nearest manifest", () => {
    const root = tmp();
    mkdirSync(join(root, "backend", "app", "tests"), { recursive: true });
    writeFileSync(join(root, "backend", "pytest.ini"), "[pytest]");
    writeFileSync(join(root, "backend", "app", "tests", "test_auth.py"), "def test_ok(): pass");

    const project = resolveTestProject(root);
    expect(project).not.toBeNull();
    expect(project?.dir.endsWith("backend")).toBe(true);
    expect(project?.command).toBe("python -m pytest -q");
  });

  it("detects Python by requirements.txt", () => {
    const root = tmp();
    mkdirSync(join(root, "backend", "tests"), { recursive: true });
    writeFileSync(join(root, "backend", "requirements.txt"), "pytest>=8");
    writeFileSync(join(root, "backend", "tests", "test_x.py"), "def test_ok(): pass");

    expect(resolveTestProject(root)?.command).toBe("python -m pytest -q");
  });

  it("keeps the workspace root for a root JS project", () => {
    const root = tmp();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    writeFileSync(join(root, "src", "a.test.ts"), "test('a', () => {})");

    const project = resolveTestProject(root);
    expect(project?.dir).toBe(root);
    expect(project?.command).toBe("vitest run");
  });

  it("returns null when there is no test file", () => {
    const root = tmp();
    expect(resolveTestProject(root)).toBeNull();
  });

  it("detectTestCommand returns null for a directory without markers", () => {
    expect(detectTestCommand(tmp())).toBeNull();
  });

  it("не запускает bun test в корне workspace-контейнера с чужими fixture-тестами", () => {
    // ses_mx75dslb: workspace E:\LLM — набор проектов. Аудит нашёл fixture-тест
    // в docs/bench-results/.../acceptance.test.ts и запустил `bun test` в корне,
    // получив «94 failed / 34 passed» из чужого прогона.
    const root = tmp();
    const fixture = join(root, "docs", "bench-results", "fixtures");
    mkdirSync(fixture, { recursive: true });
    writeFileSync(join(fixture, "acceptance.test.ts"), "test('x', () => {})");

    expect(resolveTestProject(root)).toBeNull();
  });

  it("не сканирует корень диска как контейнер (home/drive-root guard)", () => {
    expect(resolveTestProject(parse(process.cwd()).root)).toBeNull();
  });

  it("не запускает вложенный чужой проект, если файлы задачи вне него", () => {
    const root = tmp();
    mkdirSync(join(root, "other", "tests"), { recursive: true });
    writeFileSync(join(root, "other", "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    writeFileSync(join(root, "other", "tests", "a.test.ts"), "test('a', () => {})");
    const taskFile = join(root, "task", "notes.md");
    mkdirSync(join(root, "task"), { recursive: true });
    writeFileSync(taskFile, "hello");

    expect(resolveTestProject(root, [taskFile])).toBeNull();
    expect(resolveTestProject(root, [join(root, "other", "tests", "a.test.ts")])?.dir).toBe(
      join(root, "other"),
    );
  });
});
