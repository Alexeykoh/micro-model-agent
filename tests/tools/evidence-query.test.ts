import { describe, it, expect } from "vitest";
import type { ToolContext } from "../../src/tools/types";
import { evidenceQueryTool } from "../../src/tools/evidence-query";
import { createEvidencePort } from "../../src/modules/evidence/api";

const PAGE = [
  "# Prices",
  "Widget 749,99 ƃ",
  "Delivery 10 499 руб",
  "Updated 6.12.2026",
].join("\n");

function ctxFor(port: ReturnType<typeof createEvidencePort>, sessionId = "s1"): ToolContext {
  return { evidence: port, sessionId } as unknown as ToolContext;
}

describe("evidence_query tool", () => {
  it("returns anchored, normalized facts for a question", async () => {
    const port = createEvidencePort();
    const index = port.ingest("https://example.com/prices", PAGE, "abcdef1234567890", "s1");

    const result = await evidenceQueryTool.handler(ctxFor(port), {
      handle: index.handle,
      question: "цены",
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain("#e:");
    expect(result.output).toContain("749.99");
    expect(result.output).toContain("BYN");
    expect(result.output).toContain("raw:");
    expect(result.output).toContain("line:");
    expect(result.output).toMatch(/^<untrusted-web-content/);
    expect(result.output).toMatch(/<\/untrusted-web-content>$/);
    expect(result.output).not.toContain("tmp/web-pages");
    expect(result.output).not.toContain("read_file(");
  });

  it("rejects a handle from another session", async () => {
    const port = createEvidencePort();
    const index = port.ingest("https://example.com/prices", PAGE, "abcdef1234567890", "s1");

    const result = await evidenceQueryTool.handler(ctxFor(port, "other"), {
      handle: index.handle,
      question: "цены",
    });

    expect(result.success).toBe(false);
    expect(result.output).toContain("unknown or expired");
  });

  it("caps the number of facts with topK", async () => {
    const port = createEvidencePort();
    const index = port.ingest("https://example.com/prices", PAGE, "abcdef1234567890", "s1");

    const result = await evidenceQueryTool.handler(ctxFor(port), {
      handle: index.handle,
      question: "цены",
      topK: 1,
    });

    expect(result.success).toBe(true);
    expect(result.output.match(/#e:\d+/g)?.length).toBe(1);
    expect(result.output.length).toBeLessThanOrEqual(3500);
  });

  it("prints context next to each fact and never asks for a browser", async () => {
    const port = createEvidencePort();
    const sellerPage = [
      "# Prices",
      "ООО Медиа Маркет групп",
      "984,60 ƃ",
      "3,9 34 отзыва",
      "–7%",
    ].join("\n");
    const index = port.ingest("https://example.com/prices", sellerPage, "abcdef1234567890", "s1");

    const result = await evidenceQueryTool.handler(ctxFor(port), {
      handle: index.handle,
      question: "продавцы и цены",
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain("context:");
    expect(result.output).toContain("ООО Медиа Маркет групп");
    expect(result.output).not.toContain("browser");
    expect(result.output).not.toContain("curl");
    expect(result.output).not.toContain("mcp__playwright");
  });

  it("keeps the reported count equal to the visible anchors under the output cap", async () => {
    const port = createEvidencePort();
    const lines = Array.from({ length: 15 }, (_, i) => `Магазин ${i} 9${i}0,00 BYN ${"x".repeat(120)}`);
    const index = port.ingest("https://example.com/prices", lines.join("\n"), "abcdef1234567890", "s1");

    const result = await evidenceQueryTool.handler(ctxFor(port), {
      handle: index.handle,
      question: "цены",
    });

    const reported = Number(result.output.match(/Facts \((\d+)\)/)?.[1]);
    const visible = result.output.match(/#e:\d+/g)?.length ?? 0;
    expect(reported).toBe(visible);
    expect(result.data?.count).toBe(visible);
    expect(result.output.length).toBeLessThanOrEqual(3500);
    expect(result.output).toMatch(/<\/untrusted-web-content>$/);
  });

  it("never treats a path-like handle as a file", async () => {
    const port = createEvidencePort();

    const result = await evidenceQueryTool.handler(ctxFor(port), {
      handle: "../../etc/passwd",
      question: "цены",
    });

    expect(result.success).toBe(false);
    expect(result.output).toContain("unknown or expired");
  });

  it("fails honestly when the evidence port is unavailable", async () => {
    const result = await evidenceQueryTool.handler({} as unknown as ToolContext, {
      handle: "ev:web:abcdef1234567890",
      question: "цены",
    });

    expect(result.success).toBe(false);
    expect(result.output).toContain("unknown or expired");
  });
});
