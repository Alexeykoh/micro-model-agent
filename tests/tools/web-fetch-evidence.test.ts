import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performWebFetch } from "../../src/tools/web-fetch";
import { createEvidencePort } from "../../src/modules/evidence/api";

/** Длинная страница с секциями, ценами и датой — больше капа и превью. */
function longPage(): string {
  const lines = [
    "# Prices",
    "Widget 749,99 ƃ",
    "Delivery 10 499 руб",
    "Updated 6.12.2026",
    "",
  ];
  for (let i = 0; i < 120; i++) lines.push(`line ${i} ${"filler ".repeat(20)}`);
  return lines.join("\n");
}

let originalFetch: typeof globalThis.fetch;
let pageDir: string;

function stubFetch(body: string): void {
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(`<main>${body}</main>`, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    )) as typeof globalThis.fetch;
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  pageDir = mkdtempSync(join(tmpdir(), "mma-evidence-web-"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  rmSync(pageDir, { recursive: true, force: true });
});

describe("web_fetch model contract (Evidence Handle)", () => {
  it("returns a compact handle envelope instead of a file path", async () => {
    stubFetch(longPage());
    const port = createEvidencePort();

    const result = await performWebFetch("https://example.com/prices", {
      evidence: port,
      sessionId: "s1",
      pageStoreDir: pageDir,
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain("handle: ev:web:");
    expect(result.output).toContain("source: https://example.com/prices");
    expect(result.output).toContain("summary:");
    expect(result.output).toContain("index: sections=");
    expect(result.output).toContain("prices=");
    expect(result.output).toContain("dates=");
    expect(result.output).toContain("preview:");
    expect(result.output).toContain("coverage: indexed=");
    expect(result.output).toContain("next: evidence_query(");
    // Хеш остаётся машиночитаемым signature, но путь — только внутри data.
    expect(result.data?.contentHash).toMatch(/^[0-9a-f]{8}$/);
    expect(result.data?.fullPath).toBeTruthy();
  });

  it("never exposes paths, offsets or the download tool to the model", async () => {
    stubFetch(longPage());
    const port = createEvidencePort();

    const result = await performWebFetch("https://example.com/prices", {
      evidence: port,
      sessionId: "s1",
      pageStoreDir: pageDir,
    });

    expect(result.output).not.toContain("read_file(");
    expect(result.output).not.toContain("offset=");
    expect(result.output).not.toContain("tmp/web-pages");
    expect(result.output).not.toContain("download_file");
    expect(result.output).not.toMatch(/(?:^|[\s("'])[A-Za-z]:[\\/]/);
    expect(result.output).not.toMatch(/\.\.[\\/]/);
    expect(result.output).not.toMatch(/\.txt\b/);
    expect(result.output).not.toContain(String(result.data?.fullPath));
  });

  it("frames the preview as untrusted data", async () => {
    stubFetch(longPage());
    const port = createEvidencePort();

    const result = await performWebFetch("https://example.com/prices", {
      evidence: port,
      sessionId: "s1",
      pageStoreDir: pageDir,
    });

    expect(result.output).toMatch(/^<untrusted-web-content source="https:\/\/example\.com\/prices">/);
    expect(result.output).toMatch(/<\/untrusted-web-content>$/);
    expect(result.output).toContain("preview:\n# Prices");
  });

  it("ingests the full page under a session-scoped handle", async () => {
    stubFetch(longPage());
    const port = createEvidencePort();

    const result = await performWebFetch("https://example.com/prices", {
      evidence: port,
      sessionId: "s1",
      pageStoreDir: pageDir,
    });
    const handle = String(result.output.match(/handle: (ev:web:[0-9a-f]+)/)?.[1] ?? "");

    expect(handle).toMatch(/^ev:web:[0-9a-f]+$/);
    expect(port.resolve(handle, "s1")?.totalFacts).toBeGreaterThan(0);
    expect(port.resolve(handle, "other-session")).toBeNull();
  });

  it("reports degraded coverage when the evidence port is absent", async () => {
    stubFetch(longPage());

    const result = await performWebFetch("https://example.com/prices", {
      sessionId: "s1",
      pageStoreDir: pageDir,
    });

    expect(result.output).toContain("coverage: indexed=0");
    expect(result.output).toContain("degraded=true");
    expect(result.output).not.toContain("next: evidence_query(");
    expect(result.output).not.toContain("read_file(");
  });
});
