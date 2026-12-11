import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performWebFetch, webFetchTool } from "../../src/tools/web-fetch";
import { readWebPage } from "../../src/tools/web-page-store";
import { setLocale, t } from "../../src/i18n/index";

// Hermetic: `web_fetch` calls the process-global `fetch`. `bun test` runs test
// files concurrently in one process, and other suites swap `global.fetch`
// (LM Studio probes answer 404 to unrelated URLs), so a live-network call here
// races a neighbour's mock. Stub `fetch` per test instead of hitting zed.dev.
let originalFetch: typeof globalThis.fetch;
let pageDir: string;

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function stubFetch(responder: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = ((url: unknown) => {
    try {
      return Promise.resolve(responder(String(url)));
    } catch (e) {
      return Promise.reject(e);
    }
  }) as typeof globalThis.fetch;
}

/** Страница длиннее и капа (5000 символов), и превью (15 строк). */
function longPage(): string {
  return Array.from(
    { length: 120 },
    (_, i) => `<p>line ${i} ${"filler ".repeat(20)}</p>`,
  ).join("\n");
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  pageDir = mkdtempSync(join(tmpdir(), "mma-web-fetch-"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  rmSync(pageDir, { recursive: true, force: true });
  setLocale("en");
});

// > MIN_CONTENT_CHARS (200) so the page is not treated as a JS shell.
const MAIN_TEXT = "Zen is a high-performance multiplayer code editor. ".repeat(6);

describe("web_fetch tool", () => {
  it("fetches a page and cleans it to markdown (no script/style)", async () => {
    stubFetch(() =>
      htmlResponse(
        `<html><head><style>.x{color:red}</style><script>window.y=1</script></head>` +
          `<body><nav>Home About</nav><main><p>${MAIN_TEXT}</p></main>` +
          `<footer>Copyright</footer></body></html>`,
      ),
    );

    const result = await webFetchTool.handler({} as any, { url: "https://zed.dev/" });

    expect(result.success).toBe(true);
    expect(result.output).toContain("high-performance multiplayer code editor");
    expect(result.output).not.toContain("<script>");
    expect(result.output).not.toContain("<style>");
    expect(result.display).toMatch(/#[0-9a-f]{8}/);
    expect(result.data?.contentHash).toMatch(/^[0-9a-f]{8}$/);
  });

  it("gives different URLs with identical content the same short hash", async () => {
    stubFetch(() => htmlResponse(`<main><p>${MAIN_TEXT}</p></main>`));
    const a = await webFetchTool.handler({} as any, { url: "https://a.example/" });
    const b = await webFetchTool.handler({} as any, { url: "https://b.example/" });

    expect(a.data?.contentHash).toBe(b.data?.contentHash);
  });

  it("saves the full cleaned page for internal gates without exposing the path", async () => {
    stubFetch(() => htmlResponse(`<main>${longPage()}</main>`));

    const result = await performWebFetch("https://zed.dev/", {
      pageStoreDir: pageDir,
      sessionId: "s1",
    });
    const fullPath = String(result.data?.fullPath);

    expect(result.success).toBe(true);
    expect(existsSync(fullPath)).toBe(true);
    const saved = readFileSync(fullPath, "utf-8");
    expect(saved).toContain("line 119");
    expect(saved.split("\n").length).toBe(120);
    expect(result.data?.fullLines).toBe(120);
    // Путь живёт только в `data` для hallucination/critic; модель видит конверт.
    expect(result.output).not.toContain(fullPath);
    expect(result.output).not.toContain("read_file(");
    expect(result.output).not.toContain("offset=");
    expect(result.output).not.toContain("tmp/web-pages");
    expect(result.output).toContain("coverage: indexed=0");
    expect(result.output).toContain("degraded=true");
  });

  it("returns a workspace-relative page path when baseDir is set", async () => {
    stubFetch(() => htmlResponse(`<main>${longPage()}</main>`));

    const result = await performWebFetch("https://zed.dev/", {
      baseDir: pageDir,
      sessionId: "s1",
    });
    const relativePath = `tmp/web-pages/s1/${String(result.data?.contentHash)}.txt`;

    expect(result.success).toBe(true);
    expect(result.data?.fullPath).toBe(relativePath);
    expect(existsSync(join(pageDir, relativePath))).toBe(true);
    // Относительный путь — тоже внутренний артефакт, в вывод модели не идёт.
    expect(result.output).not.toContain(relativePath);
    expect(result.output).not.toContain("read_file(");
    expect(result.output).not.toContain(pageDir);
    // `https://` в source не считаем диском: ищем букву диска на границе.
    expect(result.output).not.toMatch(/(?:^|[\s("'])[A-Za-z]:[\\/]/);
    expect(String(result.data?.fullPath)).not.toContain("\\");
  });

  it("does not save a file or add a hint for a short page", async () => {
    stubFetch(() => htmlResponse(`<main><p>${MAIN_TEXT}</p></main>`));

    const result = await performWebFetch("https://zed.dev/", {
      pageStoreDir: pageDir,
      sessionId: "s1",
    });

    expect(result.success).toBe(true);
    expect(result.data?.fullPath).toBeUndefined();
    expect(result.output).not.toContain("read_file(");
    expect(readdirSync(pageDir)).toEqual([]);
  });

  it("truncates content larger than the response cap with a marker", async () => {
    stubFetch(() => htmlResponse(`<main><p>${"lorem ipsum ".repeat(2000)}</p></main>`));

    const result = await performWebFetch("https://zed.dev/", {
      pageStoreDir: pageDir,
      sessionId: "s1",
    });

    expect(result.success).toBe(true);
    expect(result.output.length).toBeLessThanOrEqual(15100);
    expect(result.display).toContain("truncated");
    // Обрезка видна через coverage/degraded, а не через путь к файлу.
    expect(result.output).toContain("coverage:");
    expect(result.output).toContain("degraded=true");
    expect(result.output).not.toContain("read_file(");
    expect(existsSync(String(result.data?.fullPath))).toBe(true);
  });

  it("fails open when the page artifact cannot be written", async () => {
    // Существующий файл вместо каталога: mkdirSync(<file>/web-pages/...) падает
    // с ENOTDIR и на Windows, и на POSIX, поэтому saveWebPage вернёт null.
    const blockedDir = join(pageDir, "not-a-directory.txt");
    writeFileSync(blockedDir, "occupied", "utf-8");
    stubFetch(() => htmlResponse(`<main>${longPage()}</main>`));

    const result = await performWebFetch("https://zed.dev/", {
      pageStoreDir: blockedDir,
      sessionId: "s1",
    });

    expect(result.success).toBe(true);
    expect(result.data?.fullPath).toBeUndefined();
    // Не обещаем путь к несуществующему файлу: подсказки read_file нет.
    expect(result.output).not.toContain("read_file(");
    // Но сам факт обрезки по-прежнему виден модели — через coverage.
    expect(result.output).toContain("coverage:");
    expect(result.display).toContain("truncated");
  });

  it("keeps compact coverage when a multi-line page is previewed", async () => {
    stubFetch(() => htmlResponse(`<main>${longPage()}</main>`));

    const result = await performWebFetch("https://zed.dev/", {
      pageStoreDir: pageDir,
      sessionId: "s1",
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain("more lines");
    expect(result.output).toContain("coverage: indexed=");
    expect(result.output).not.toContain("read_file(");
    expect(result.output).toMatch(/<\/untrusted-web-content>$/);
  });

  it("surfaces a non-OK HTTP response as a failure", async () => {
    stubFetch(() => new Response("nope", { status: 404 }));

    const result = await webFetchTool.handler({} as any, { url: "https://zed.dev/" });

    expect(result.success).toBe(false);
    expect(result.output).toContain("404");
  });

  it("handles request errors gracefully", async () => {
    stubFetch(() => {
      throw new Error("network down");
    });

    const result = await webFetchTool.handler({} as any, {
      url: "https://this-domain-does-not-exist-12345.com",
    });

    expect(result.success).toBe(false);
  });
});

describe("readWebPage", () => {
  it("reads a saved page by relative path inside baseDir", () => {
    const rel = "tmp/web-pages/s1/abc123.txt";
    mkdirSync(join(pageDir, "tmp", "web-pages", "s1"), { recursive: true });
    writeFileSync(join(pageDir, rel), "цена 10499 руб", "utf-8");

    expect(readWebPage(rel, pageDir)).toBe("цена 10499 руб");
  });

  it("rejects absolute paths, traversal and missing files (fail-open)", () => {
    expect(readWebPage(join(pageDir, "tmp/web-pages/s1/abc123.txt"), pageDir)).toBeNull();
    expect(readWebPage("../outside.txt", pageDir)).toBeNull();
    expect(readWebPage("tmp/web-pages/s1/missing.txt", pageDir)).toBeNull();
  });

  it("rejects symlink files and directories escaping baseDir", () => {
    // Симлинк внутри workspace указывает наружу: realpath-проверка обязана
    // отклонить и файл, и каталог, иначе гейт поверит чужому артефакту.
    const outside = mkdtempSync(join(tmpdir(), "mma-web-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "10499", "utf-8");
      symlinkSync(join(outside, "secret.txt"), join(pageDir, "link.txt"), "file");
      symlinkSync(outside, join(pageDir, "linkdir"), "junction");

      expect(readWebPage("link.txt", pageDir)).toBeNull();
      expect(readWebPage("linkdir/secret.txt", pageDir)).toBeNull();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("web_fetch i18n", () => {
  it("defines the partial-page hint in en and ru with the same placeholders", () => {
    const params = { path: "/tmp/page.txt", offset: 16, limit: 200, lines: 120 };
    const en = t("tool.web_fetch_partial", params);
    expect(en).not.toBe("tool.web_fetch_partial");
    expect(en).toContain("/tmp/page.txt");
    expect(en).toContain("offset=16");
    expect(en).toContain("limit=200");

    setLocale("ru");
    const ru = t("tool.web_fetch_partial", params);
    expect(ru).not.toBe("tool.web_fetch_partial");
    expect(ru).toContain("/tmp/page.txt");
    expect(ru).toContain("offset=16");
    expect(ru).toContain("limit=200");
  });
});
