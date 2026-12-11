import { describe, it, expect, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractAmountClaims, checkWebClaims } from "../src/core/hallucination/web-claims";
import { buildEvidencePack } from "../src/modules/critic/evidence";
import { HallucinationGate } from "../src/core/agent/hallucination-gate";
import { createLoopState } from "../src/core/agent/loop-state";
import { lastToolEvidence } from "../src/core/agent/hallucination-claims";
import {
  clearToolResultData,
  rememberToolResultData,
} from "../src/core/context/tool-result-data";

describe("extractAmountClaims", () => {
  it("extracts grouped amounts and currency-marked numbers", () => {
    expect(extractAmountClaims("от 25 000 до 140 000 руб.")).toEqual(["25000", "140000"]);
    expect(extractAmountClaims("цена 15000 BYN")).toContain("15000");
  });

  it("ignores years and ids without a currency marker", () => {
    expect(extractAmountClaims("в 2026 году отчёт 1234")).toEqual([]);
  });

  it("ignores dates even when a currency marker is nearby", () => {
    expect(extractAmountClaims("## Список покупок в Минске (BYN, 6.12.2026)")).toEqual([]);
    expect(extractAmountClaims("06.12.2026 BYN")).toEqual([]);
    expect(extractAmountClaims("2026-12-06 BYN")).toEqual([]);
    expect(extractAmountClaims("12/2026 BYN")).toEqual([]);
    expect(extractAmountClaims("6.12.2026 г. BYN")).toEqual([]);
    expect(extractAmountClaims("12.2026 BYN")).toEqual([]);
    expect(extractAmountClaims("12-2026 BYN")).toEqual([]);
    expect(extractAmountClaims("2026/12 BYN")).toEqual([]);
  });

  it("keeps decimal and grouped amounts", () => {
    expect(extractAmountClaims("от 749,99 Br")).toContain("74999");
    expect(extractAmountClaims("839,00 руб")).toContain("83900");
    expect(extractAmountClaims("45 000")).toContain("45000");
    expect(extractAmountClaims("15000 руб")).toContain("15000");
    expect(extractAmountClaims("749,99")).toEqual([]);
    expect(extractAmountClaims("839,00")).toEqual([]);
  });

  it("ignores currency rates with 3+ digits after the separator", () => {
    expect(extractAmountClaims("курс 1 RUB = 0,036509 BYN")).toEqual([]);
    expect(extractAmountClaims("курс 1,2345 BYN")).toEqual([]);
    expect(extractAmountClaims("курс 0.036509 BYN")).toEqual([]);
    expect(extractAmountClaims("курс 0,0455 BYN")).toEqual([]);
    expect(extractAmountClaims("курс 0,036 BYN")).toEqual([]);
  });

  it("ignores currency rates followed by punctuation", () => {
    expect(extractAmountClaims("курс 0,036509.")).toEqual([]);
    expect(extractAmountClaims("курс 1,2345.")).toEqual([]);
    expect(extractAmountClaims("курс 0,036509, цена 749,99 Br")).toEqual(["74999"]);
    expect(extractAmountClaims("курс 0.036509. BYN")).toEqual([]);
  });

  it("does not turn a comma chain into an amount", () => {
    expect(extractAmountClaims("курс 0,036509,123 BYN")).toEqual([]);
    expect(extractAmountClaims("курс 0,036509,123")).toEqual([]);
  });

  it("keeps comma-grouped amounts", () => {
    expect(extractAmountClaims("1,234,567 BYN")).toContain("1234567");
    expect(extractAmountClaims("12,345,678")).toContain("12345678");
  });

  it("keeps real amounts when a rate is nearby", () => {
    expect(extractAmountClaims("749,99 Br")).toContain("74999");
    expect(extractAmountClaims("839,00 руб")).toContain("83900");
    expect(extractAmountClaims("45 000")).toContain("45000");
    expect(extractAmountClaims("15000 руб")).toContain("15000");
    expect(extractAmountClaims("10499 руб")).toContain("10499");
    expect(extractAmountClaims("10 499")).toContain("10499");
    expect(extractAmountClaims("45,000")).toContain("45000");
    expect(extractAmountClaims("курс 0,036509 BYN; цена 749,99 Br")).toEqual(["74999"]);
  });
});

describe("checkWebClaims", () => {
  it("flags amounts absent from fetched pages", () => {
    const res = checkWebClaims("Rockhopper от 25 000 руб.", [
      { name: "web_fetch", ok: true, text: "page without numbers" },
    ]);
    expect(res?.tool).toBe("web-grounding");
    expect(res?.snippet).toContain("25000");
  });

  it("passes when the amount appears on a fetched page", () => {
    expect(
      checkWebClaims("Rockhopper от 25 000 руб.", [
        { name: "web_fetch", ok: true, text: "цена 25000 рублей" },
      ]),
    ).toBeNull();
  });

  it("ignores turns with no web tools", () => {
    expect(checkWebClaims("25 000 руб", [{ name: "bash", ok: true, text: "x" }])).toBeNull();
  });

  it("does not flag a date next to a currency marker", () => {
    expect(
      checkWebClaims("## Список покупок в Минске (BYN, 6.12.2026)", [
        { name: "web_fetch", ok: true, text: "страница загружена" },
      ]),
    ).toBeNull();
  });

  it("does not flag a comma decimal when the page uses a dot", () => {
    expect(checkWebClaims("749,99 Br", [{ name: "web_fetch", ok: true, text: "цена 749.99 Br" }])).toBeNull();
  });

  it("does not flag a currency rate when a page was fetched", () => {
    expect(
      checkWebClaims("курс 1 RUB = 0,036509 BYN", [
        { name: "web_fetch", ok: true, text: "страница загружена" },
      ]),
    ).toBeNull();
  });

  it("does not flag a rate followed by a period", () => {
    expect(
      checkWebClaims("курс 0,036509.", [{ name: "web_fetch", ok: true, text: "страница" }]),
    ).toBeNull();
  });

  it("does not flag a rate next to a verified amount", () => {
    expect(
      checkWebClaims("курс 1 RUB = 0,036509 BYN; цена 749,99 Br", [
        { name: "web_fetch", ok: true, text: "цена 749.99 Br" },
      ]),
    ).toBeNull();
  });
});

describe("critic evidence web grounding (claim-aware)", () => {
  it("lists unverified claims absent from a fetched page", () => {
    const pack = buildEvidencePack({
      task: "bike prices",
      answerText: "Rockhopper от 25 000 руб.",
      toolEvents: [
        { tool: "web_fetch", args: { url: "x" }, ok: true, output: "R".repeat(400) },
      ],
    });
    expect(pack.webGrounding?.verified).toBe(false);
    expect(pack.webGrounding?.unverifiedClaims).toContain("25000");
  });

  it("stays verified when the claim is present in the fetched text", () => {
    const pack = buildEvidencePack({
      task: "bike prices",
      answerText: "Rockhopper от 25 000 руб.",
      toolEvents: [
        { tool: "web_fetch", args: { url: "x" }, ok: true, output: `цена 25000 руб ${"x".repeat(400)}` },
      ],
    });
    expect(pack.webGrounding?.verified).toBe(true);
    expect(pack.webGrounding?.unverifiedClaims).toBeUndefined();
  });
});

/** Страница, чья цена лежит ГЛУБЖЕ урезанного вывода web_fetch. */
function savedPage(baseDir: string, body: string): { fullPath: string; preview: string } {
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 8);
  const fullPath = `tmp/web-pages/s1/${hash}.txt`;
  mkdirSync(join(baseDir, "tmp", "web-pages", "s1"), { recursive: true });
  writeFileSync(join(baseDir, fullPath), body, "utf-8");
  const preview = `<untrusted-web-content source="https://shop.example">\n${body.slice(0, 120)}\n... (truncated)\n</untrusted-web-content>`;
  return { fullPath, preview };
}

const DEEP_PAGE = `Каталог велосипедов\n${"x".repeat(600)}\nцена 10499 руб\n${"y".repeat(200)}`;

describe("web_fetch saved-page evidence", () => {
  let dir = "";
  afterEach(() => {
    clearToolResultData();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("does not retract an amount that exists only in the saved page", async () => {
    dir = mkdtempSync(join(tmpdir(), "mma-web-evidence-"));
    const { fullPath, preview } = savedPage(dir, DEEP_PAGE);
    expect(preview).not.toContain("10499");
    rememberToolResultData("call-web-1", { fullPath, fullLines: 20 });

    const history = [
      {
        role: "tool",
        name: "web_fetch",
        content: preview,
        success: true,
        tool_call_id: "call-web-1",
        arguments: { url: "https://shop.example" },
      },
    ];
    const deps = {
      state: createLoopState(),
      textContent: "Итог: велосипед за 10499 руб.",
      input: "найди цену",
      exitOnComplete: false,
      hasFinalAudit: false,
      logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
      contextManager: { addMessage() {}, getActiveHistory: () => history },
      verbose: false,
      baseDir: dir,
    } as never;
    const detector = {
      validate: () => ({ status: "pass" as const }),
      getConfidenceCheck: () => ({ setPreviousResponse() {} }),
    } as never;

    expect(await new HallucinationGate(detector).evaluate(deps)).toEqual({ action: "accept" });
  });

  it("enriches ClaimToolEvidence text with the full page, not the truncated output", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-web-evidence-"));
    const { fullPath, preview } = savedPage(dir, DEEP_PAGE);
    rememberToolResultData("call-web-2", { fullPath, fullLines: 20 });
    const history = [
      {
        role: "tool",
        name: "web_fetch",
        content: preview,
        success: true,
        tool_call_id: "call-web-2",
      },
    ];
    const evidence = lastToolEvidence({
      state: createLoopState(),
      contextManager: { getActiveHistory: () => history },
      baseDir: dir,
    } as never);

    expect(evidence).toHaveLength(1);
    expect(evidence[0].text).toContain("10499");
    expect(checkWebClaims("велосипед за 10499 руб", evidence)).toBeNull();
  });

  it("fails open when the saved page is missing — no false verification", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-web-evidence-"));
    const { preview } = savedPage(dir, DEEP_PAGE);
    rememberToolResultData("call-web-3", { fullPath: "tmp/web-pages/s1/deadbeef.txt" });
    const history = [
      {
        role: "tool",
        name: "web_fetch",
        content: preview,
        success: true,
        tool_call_id: "call-web-3",
      },
    ];
    const evidence = lastToolEvidence({
      state: createLoopState(),
      contextManager: { getActiveHistory: () => history },
      baseDir: dir,
    } as never);

    expect(evidence).toHaveLength(1);
    expect(evidence[0].text).toBe(preview);
    expect(checkWebClaims("велосипед за 10499 руб", evidence)?.snippet).toContain("10499");
  });

  it("reports a degraded diagnostic when the saved page cannot be read (INV-15)", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-web-evidence-"));
    const { preview } = savedPage(dir, DEEP_PAGE);
    rememberToolResultData("call-web-4", { fullPath: "tmp/web-pages/s1/deadbeef.txt" });
    const history = [
      {
        role: "tool",
        name: "web_fetch",
        content: preview,
        success: true,
        tool_call_id: "call-web-4",
      },
    ];
    const onDiagnostic = vi.fn();
    lastToolEvidence({
      state: createLoopState(),
      contextManager: { getActiveHistory: () => history },
      baseDir: dir,
      onDiagnostic,
    } as never);

    expect(onDiagnostic).toHaveBeenCalledWith({
      source: "core",
      operation: "hallucination.web_page",
      kind: "degraded",
      cause: "saved web page unavailable: tmp/web-pages/s1/deadbeef.txt",
      recoverable: true,
    });
  });
});
