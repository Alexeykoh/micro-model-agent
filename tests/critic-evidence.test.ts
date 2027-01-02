import { describe, it, expect, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "os";
import { join } from "path";
import { buildEvidencePack, isWorkMutation } from "../src/modules/critic/evidence";
import { renderPack } from "../src/modules/critic/client-render";
import { wrapUntrusted } from "../src/tools/web-content";
import { claimWindow } from "../src/modules/critic/web-evidence";

/**
 * Env без переменных репозитория. Git экспортирует `GIT_DIR`/`GIT_WORK_TREE`
 * хукам, и унаследованный `GIT_DIR` уводит `git init/add/commit` из temp-каталога
 * в НАСТОЯЩИЙ репозиторий (инцидент 2026-10-24: pre-push сделал его bare и
 * закоммитил пустое дерево в master).
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return env;
}

function gitAvailable(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", env: gitEnv() });
    return true;
  } catch {
    return false;
  }
}

describe("critic evidence", () => {
  it("detects work mutations", () => {
    expect(isWorkMutation("write_file")).toBe(true);
    expect(isWorkMutation("edit_file")).toBe(true);
    expect(isWorkMutation("bash")).toBe(true);
    expect(isWorkMutation("read_file")).toBe(false);
    expect(isWorkMutation("plan")).toBe(false);
  });

  it("collects changed files, commands and a bounded digest", () => {
    const pack = buildEvidencePack({
      task: "fix bug",
      planSummary: "step 1 -> done",
      toolEvents: [
        { tool: "write_file", args: { path: "src/a.ts" }, ok: true },
        { tool: "bash", args: { command: "bun test" }, ok: false },
        { tool: "read_file", args: { path: "src/a.ts" }, ok: true },
      ],
    });
    expect(pack.changedFiles).toContain("src/a.ts");
    expect(pack.commands[0]).toEqual({ command: "bun test", exitCode: 1 });
    expect(pack.toolDigest.split("\n")).toHaveLength(3);
  });

  it("attaches bash, failure and read_file outputs to digest", () => {
    const pack = buildEvidencePack({
      task: "run tests",
      toolEvents: [
        { tool: "bash", args: { command: "bun test" }, ok: false, output: "FAIL foo\n1 fail" },
        { tool: "read_file", args: { path: "src/a.ts" }, ok: true, output: "export const a = 1;" },
        { tool: "write_file", args: { path: "src/b.ts" }, ok: true, output: "export const b = 2;" },
      ],
    });
    expect(pack.toolDigest).toContain("FAIL foo");
    expect(pack.commands[0].output).toContain("FAIL foo");
    // read_file — единственный успешный не-bash вывод в дайджесте: без него
    // критик не отличает «прочитано» от «файла нет».
    expect(pack.toolDigest).toContain("export const a");
    expect(pack.toolDigest).not.toContain("export const b");
  });

  describe("file excerpts", () => {
    let tmpDir = "";
    afterEach(() => {
      if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = "";
    });

    it("reads back changed files when baseDir is provided", () => {
      tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-exc-"));
      mkdirSync(join(tmpDir, "src"), { recursive: true });
      writeFileSync(join(tmpDir, "src", "a.ts"), "export const a = 1;\n");
      const pack = buildEvidencePack({
        task: "create file",
        baseDir: tmpDir,
        toolEvents: [{ tool: "write_file", args: { path: "src/a.ts" }, ok: true }],
      });
      expect(pack.fileExcerpts).toHaveLength(1);
      expect(pack.fileExcerpts![0].path).toBe("src/a.ts");
      expect(pack.fileExcerpts![0].excerpt).toContain("export const a");
    });

    it("skips missing files and omits excerpts without baseDir", () => {
      tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-exc-"));
      const withDir = buildEvidencePack({
        task: "t",
        baseDir: tmpDir,
        toolEvents: [{ tool: "write_file", args: { path: "nope.ts" }, ok: true }],
      });
      expect(withDir.fileExcerpts).toEqual([]);
      const withoutDir = buildEvidencePack({
        task: "t",
        toolEvents: [{ tool: "write_file", args: { path: "nope.ts" }, ok: true }],
      });
      expect(withoutDir.fileExcerpts).toBeUndefined();
    });
  });

  describe("answer excerpt", () => {    it("carries the chat answer for mutation-free turns", () => {
      const pack = buildEvidencePack({
        task: "покажи пример кода react",
        toolEvents: [],
        answerText: "```tsx\nexport function TodoList() {}\n```",
      });
      expect(pack.answerExcerpt).toContain("TodoList");
    });

    it("omits the excerpt without answer text", () => {
      const pack = buildEvidencePack({ task: "fix bug", toolEvents: [] });
      expect(pack.answerExcerpt).toBeUndefined();
    });

    it("marks CONFIG DIR as valid config evidence outside workspace", () => {
      const pack = buildEvidencePack({
        task: "show provider config",
        configDir: "/config",
        toolEvents: [{ tool: "read_file", args: { path: "/config/config/provider.json" }, ok: true, output: "{}" }],
      });
      expect(pack.configDir).toBe("/config");
      expect(renderPack(pack)).toContain("CONFIG DIR: /config");
    });

    it("caps length and redacts recognizable secrets", () => {
      const pack = buildEvidencePack({
        task: "t",
        toolEvents: [],
        answerText: `key sk-abcdefghijklmnopqrstuvwx here\n${"x".repeat(5000)}`,
      });
      expect(pack.answerExcerpt).not.toContain("sk-abcdefghijklmnopqrstuvwx");
      expect(pack.answerExcerpt).toContain("sk-[REDACTED]");
      expect(pack.answerExcerpt!.length).toBeLessThanOrEqual(2000);
    });
  });

  // runIf нет в раннере (bun test) — обычный условный describe.
  if (gitAvailable()) {
    describe("git fallback", () => {
    let tmpDir = "";
    afterEach(() => {
      if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = "";
    });

    function initRepo(): void {
      const opts = { cwd: tmpDir, stdio: "ignore", env: gitEnv() } as const;
      execFileSync("git", ["init"], opts);
      execFileSync("git", ["config", "user.email", "t@t.t"], opts);
      execFileSync("git", ["config", "user.name", "t"], opts);
      execFileSync("git", ["config", "commit.gpgsign", "false"], opts);
      writeFileSync(join(tmpDir, "tracked.txt"), "v1\n");
      execFileSync("git", ["add", "."], opts);
      execFileSync("git", ["commit", "-m", "init"], opts);
    }

    it("sees files changed outside file tools (ses_mup6p61q)", () => {
      // Кейс сессии: палитра внесена Bun-скриптом через bash — в событиях
      // тулов styles.css нет, но в git diff он есть. Критик без добивки
      // выдал ложный concern.
      tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-git-"));
      initRepo();
      writeFileSync(join(tmpDir, "tracked.txt"), "v2\n"); // мимо edit_file
      writeFileSync(join(tmpDir, "new.txt"), "new\n"); // untracked

      const pack = buildEvidencePack({
        task: "recolor",
        baseDir: tmpDir,
        toolEvents: [{ tool: "bash", args: { command: "bun scripts/fix.mjs" }, ok: true }],
      });
      expect(pack.changedFiles).toContain("tracked.txt");
      expect(pack.changedFiles).toContain("new.txt");
    });

    it("is fail-open outside a repo", () => {
      tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-nogit-"));
      const pack = buildEvidencePack({
        task: "t",
        baseDir: tmpDir,
        toolEvents: [{ tool: "edit_file", args: { path: "a.ts" }, ok: true }],
      });
      expect(pack.changedFiles).toEqual(["a.ts"]);
    });
    });
  }
});

describe("critic evidence web grounding", () => {
  it("marks web grounding unverified when only failed/shell fetches happened", () => {
    const pack = buildEvidencePack({
      task: "collect bike prices",
      toolEvents: [
        { tool: "web_fetch", args: { url: "https://x" }, ok: false, output: "HTTP 404" },
        { tool: "web_fetch", args: { url: "https://y" }, ok: true, output: "nav" },
        { tool: "web_search", args: { query: "bikes" }, ok: true, output: "links" },
      ],
    });
    expect(pack.webGrounding).toEqual({ attempted: 3, verified: false });
  });

  it("marks web grounding verified when a fetch returned substantive content", () => {
    const pack = buildEvidencePack({
      task: "collect bike prices",
      toolEvents: [
        { tool: "web_fetch", args: { url: "https://x" }, ok: true, output: "R".repeat(400) },
      ],
    });
    expect(pack.webGrounding).toEqual({ attempted: 1, verified: true });
  });

  it("puts successful web fetch excerpts into the pack so figures can be checked", () => {
    const pack = buildEvidencePack({
      task: "prices",
      toolEvents: [
        {
          tool: "web_fetch",
          args: { url: "https://www.gym24.by/stoimost/" },
          ok: true,
          output: "STRUCTURED PAGE DATA: Подписка GYM24 | 99 BYN | первый месяц 199 руб. Разовое посещение | 29 BYN",
        },
      ],
      answerText: "99 руб. и 199 руб. подтверждены страницей.",
    });
    expect(pack.webExcerpts?.length).toBe(1);
    expect(pack.webExcerpts?.[0]).toContain("gym24.by/stoimost");
    expect(pack.webExcerpts?.[0]).toContain("99 BYN");
  });

  it("keeps prices from early fetches when more fetches follow (ses_mxc96pcl)", () => {
    // Реальный кейс: цена лежит в начале первой страницы Onliner, после неё —
    // ещё несколько успешных фетчей. Старый код брал slice(-3) и терял цену,
    // из-за чего критик видел «grounding gap» по данным, которые реально есть.
    const pricedPage = `STRUCTURED PAGE DATA: Onliner | Велосипед | 1 250 BYN | в наличии\n${"x".repeat(400)}`;
    const pack = buildEvidencePack({
      task: "collect bike prices from Onliner",
      toolEvents: [
        { tool: "web_fetch", args: { url: "https://onliner.by/bikes/1" }, ok: true, output: pricedPage },
        ...[2, 3, 4, 5].map((n) => ({
          tool: "web_fetch",
          args: { url: `https://onliner.by/bikes/${n}` },
          ok: true,
          output: `page ${n}: ${"y".repeat(300)}`,
        })),
      ],
      answerText: "Цена 1 250 BYN подтверждена страницей Onliner.",
    });
    const rendered = renderPack(pack);
    expect(rendered).toContain("WEB FETCH EXCERPTS:");
    // Проверяем именно выдержки, а не весь рендер: цена есть и в ответе модели,
    // но критик должен увидеть её в WEB FETCH EXCERPTS из первой страницы.
    expect(pack.webExcerpts?.some((e) => e.includes("1 250 BYN"))).toBe(true);
    expect(pack.webGrounding?.verified).toBe(true);
  });

  it("does not treat an empty or nav-only wrapped page as grounding", () => {
    // Каркас wrapUntrusted(url, "") имеет длину ~68 символов: проверка по длине
    // вывода пропускала пустые страницы/JS-шеллы и давала ложный verified=true.
    for (const body of ["", "nav"]) {
      const pack = buildEvidencePack({
        task: "collect bike prices",
        toolEvents: [
          {
            tool: "web_fetch",
            args: { url: "https://x" },
            ok: true,
            output: wrapUntrusted("https://x", body),
          },
        ],
      });
      expect(pack.webGrounding?.verified).toBe(false);
    }
  });

  it("treats a wrapped page with 200+ body chars as grounding", () => {
    const pack = buildEvidencePack({
      task: "collect bike prices",
      toolEvents: [
        {
          tool: "web_fetch",
          args: { url: "https://x" },
          ok: true,
          output: wrapUntrusted("https://x", `STRUCTURED PAGE DATA: 1 250 BYN\n${"x".repeat(250)}`),
        },
      ],
      answerText: "Цена 1 250 BYN.",
    });
    expect(pack.webGrounding?.verified).toBe(true);
  });

  it("caps web excerpts but keeps the first fetch and marks the rest", () => {
    const fetches = Array.from({ length: 13 }, (_, i) => ({
      tool: "web_fetch",
      args: { url: `https://onliner.by/bikes/${i + 1}` },
      ok: true,
      output:
        i === 0
          ? `STRUCTURED PAGE DATA: 1 250 BYN | ${"x".repeat(200)}`
          : `page ${i + 1}: ${"y".repeat(200)}`,
    }));
    const pack = buildEvidencePack({ task: "prices", toolEvents: fetches });
    expect(pack.webExcerpts?.[0]).toContain("1 250 BYN");
    expect(pack.webExcerpts?.at(-1)).toContain("+5 more web fetch excerpts");
    expect(pack.webExcerpts?.length).toBe(9); // 8 выдержек + пометка
  });

  it("does not put long web_search output into excerpts", () => {
    const pack = buildEvidencePack({
      task: "prices",
      toolEvents: [
        { tool: "web_search", args: { query: "bikes" }, ok: true, output: "search result ".repeat(100) },
      ],
    });
    expect(pack.webExcerpts).toBeUndefined();
    // web_search всё ещё считается в attempted, но страниц не даёт.
    expect(pack.webGrounding?.attempted).toBe(1);
  });

  it("omits web grounding when no web tools were used", () => {
    const pack = buildEvidencePack({
      task: "t",
      toolEvents: [{ tool: "read_file", args: { path: "a" }, ok: true }],
    });
    expect(pack.webGrounding).toBeUndefined();
  });

  it("treats figures from successful bash/API output as grounded (not only web_fetch)", () => {
    const pack = buildEvidencePack({
      task: "check release",
      answerText: "Релиз v3.7.5, ассет 72.5 MB, опубликован сегодня.",
      toolEvents: [
        { tool: "web_fetch", args: { url: "https://api.github.com/x" }, ok: false, output: "timeout" },
        {
          tool: "bash",
          args: { command: "curl api.github.com/repos/x/releases/latest" },
          ok: true,
          output: JSON.stringify({
            tag_name: "v3.7.5",
            size: "72.5 MB",
            published_at: "2027-01-02",
            body: "release notes ".repeat(30),
          }),
        },
      ],
    });
    expect(pack.webGrounding?.verified).toBe(true);
    expect(pack.webGrounding?.unverifiedClaims).toBeUndefined();
  });
});

describe("claimWindow", () => {
  it("does not match a claim inside a longer number", () => {
    expect(claimWindow("серия 1104990 и цена 10 499 BYN", "10499")).toContain("10 499 BYN");
    expect(claimWindow("серия 1104990", "10499")).toBe("");
  });
});

describe("critic evidence from saved web pages", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function savePage(body: string): { fullPath: string; preview: string } {
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 8);
    const fullPath = `tmp/web-pages/s1/${hash}.txt`;
    mkdirSync(join(dir, "tmp", "web-pages", "s1"), { recursive: true });
    writeFileSync(join(dir, fullPath), body, "utf-8");
    return { fullPath, preview: wrapUntrusted("https://shop.example", body.slice(0, 120)) };
  }

  it("sees a price that exists only in the saved page (WEB FETCH EXCERPTS + grounding)", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-critic-page-"));
    const body = `Каталог\n${"x".repeat(600)}\nSTRUCTURED PAGE DATA: 10 499 BYN\n${"y".repeat(200)}`;
    const { fullPath, preview } = savePage(body);
    expect(preview).not.toContain("10 499");

    const pack = buildEvidencePack({
      task: "цена велосипеда",
      baseDir: dir,
      answerText: "Велосипед стоит 10 499 BYN.",
      toolEvents: [
        {
          tool: "web_fetch",
          args: { url: "https://shop.example" },
          ok: true,
          output: preview,
          fullPath,
        },
      ],
    });

    expect(pack.webGrounding?.verified).toBe(true);
    expect(pack.webGrounding?.unverifiedClaims).toBeUndefined();
    const rendered = renderPack(pack);
    expect(rendered).toContain("WEB FETCH EXCERPTS:");
    expect(rendered).toContain("10 499 BYN");
  });

  it("fails open when the saved page is missing — no false grounding", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-critic-page-"));
    const { preview } = savePage(`Каталог\n${"x".repeat(600)}\nSTRUCTURED PAGE DATA: 10 499 BYN`);
    const pack = buildEvidencePack({
      task: "цена велосипеда",
      baseDir: dir,
      answerText: "Велосипед стоит 10 499 BYN.",
      toolEvents: [
        {
          tool: "web_fetch",
          args: { url: "https://shop.example" },
          ok: true,
          output: preview,
          fullPath: "tmp/web-pages/s1/missing.txt",
        },
      ],
    });

    expect(pack.webGrounding?.verified).toBe(false);
    expect(pack.webGrounding?.unverifiedClaims).toContain("10499");
  });
});
