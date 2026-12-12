// Compact REPL (спека 2026-12-12): баннер 1 строка, group-head, truncate, промпт `›`.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { compactBannerRow, printBanner, formatCompactCtx, compactProvidersLine } from "../src/cli/repl-banner";
import type { ReplBannerHost } from "../src/cli/repl-banner";
import {
  COMPACT_PATH_MAX,
  formatGroupHead,
  toolBranch,
  truncateCompactPath,
} from "../src/ui/renderer-compact";
import { inputHint, inputPrompt } from "../src/cli/repl-prompt";
import type { ReplPromptHost } from "../src/cli/repl-prompt";
import { Renderer } from "../src/ui/renderer";
import { OutputBus } from "../src/output/bus";
import { OutputChannel } from "../src/output";
import { setLocale } from "../src/i18n/index";

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const clean = (text: string): string => text.replace(ANSI_RE, "");

function makeBannerHost(
  overrides: Record<string, unknown> = {},
): { host: ReplBannerHost; lines: string[] } {
  const lines: string[] = [];
  const stream = {
    write: (s: string) => {
      lines.push(s);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  const channel = new OutputChannel(new OutputBus(), {
    out: stream,
    err: stream,
    color: false,
  });
  const host = {
    config: {
      provider: { type: "opencode-go", baseUrl: "http://127.0.0.1:11434" },
      model: "deepseek-v4.1-flash",
      contextWindow: 1_000_000,
    },
    agent: {},
    output: channel,
    baseDir: "/tmp/mma-test",
    configDir: "/tmp/mma-test-config",
    noAgentsMd: true,
    slog: {},
    sessionManager: {
      getActiveMeta: () => ({ id: "ses_xxx1234567890", name: "test", messageCount: 0 }),
    },
    ...overrides,
  } as unknown as ReplBannerHost;
  return { host, lines };
}

function makeRenderer(): { renderer: Renderer; text: () => string } {
  const parts: string[] = [];
  const stream = {
    write: (s: string) => {
      parts.push(s);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  const channel = new OutputChannel(new OutputBus(), {
    out: stream,
    err: stream,
    color: false,
  });
  const renderer = new Renderer({ rich: true, spinner: false, channel, width: 80 });
  return { renderer, text: () => parts.join("") };
}

describe("compact banner", () => {
  beforeEach(() => setLocale("ru"));
  afterEach(() => setLocale("en"));

  it("fits in one line with channel, provider/model, window and message count", () => {
    const { host } = makeBannerHost();
    const row = clean(compactBannerRow(host));
    expect(row).not.toContain("\n");
    expect(row).toContain("◇ dev ·");
    expect(row).toContain("opencode-go/deepseek-v4.1-flash");
    expect(row).toContain("1.0M");
    expect(row).toContain("0 сообщ.");
    expect(row).toContain("ses_xxx12345");
  });

  it("renders offline and update pills when provided", () => {
    const { host } = makeBannerHost();
    const row = clean(compactBannerRow(host, { offlineCount: 2, updateNote: "0.26.7" }));
    expect(row).not.toContain("\n");
    expect(row).toContain("+2 оффлайн");
    expect(row).toContain("апдейт 0.26.7");
  });

  it("omits session segment and pills without data", () => {
    const { host } = makeBannerHost({ sessionManager: undefined });
    const row = clean(compactBannerRow(host));
    expect(row).not.toContain("\n");
    expect(row).not.toContain("ses_");
    expect(row).not.toContain("оффлайн");
  });

  it("printBanner writes a single content line", () => {
    const { host, lines } = makeBannerHost();
    printBanner(host);
    const content = lines.map((chunk) => clean(chunk)).join("").split("\n");
    expect(content.filter((line) => line.length > 0)).toHaveLength(1);
  });

  it("formats context window compactly", () => {
    expect(formatCompactCtx(1_000_000)).toBe("1.0M");
    expect(formatCompactCtx(32_000)).toBe("32K");
    expect(formatCompactCtx(512)).toBe("512");
  });

  it("collapses provider failures into one line with /doctor hint", () => {
    expect(compactProvidersLine([])).toBeNull();
    const line = clean(compactProvidersLine(["GigaChat4", "PolyStrata"]) ?? "");
    expect(line).toContain("+2");
    expect(line).toContain("GigaChat4");
    expect(line).toContain("/doctor");
    expect(line).not.toContain("\n");
  });
});

describe("compact tool groups", () => {
  beforeEach(() => setLocale("ru"));
  afterEach(() => setLocale("en"));

  it("group-head matches the spec format", () => {
    const head = clean(formatGroupHead(2, 3, 1500));
    expect(head).toContain("──");
    expect(head).toContain("шаг 2");
    expect(head).toContain("3");
    expect(head).toContain("1.5s");
  });

  it("truncates long paths to 48 chars keeping the tail", () => {
    const long = `/very/long/path/${"segment-".repeat(10)}file.ts`;
    const out = truncateCompactPath(long);
    expect(out.length).toBeLessThanOrEqual(COMPACT_PATH_MAX);
    expect(out.startsWith("…")).toBe(true);
    expect(out.endsWith("file.ts")).toBe(true);
    expect(truncateCompactPath("src/a.ts")).toBe("src/a.ts");
  });

  it("branches single vs continued tools", () => {
    expect(toolBranch(false)).toBe("└─");
    expect(toolBranch(true)).toBe("├─");
  });

  it("renderer marks the first tool └─ and the chained one ├─", () => {
    const { renderer, text } = makeRenderer();
    renderer.toolStart("read_file", { path: "src/a.ts" });
    renderer.toolEnd("read_file", 4, false);
    renderer.toolStart("read_file", { path: "src/b.ts" });
    renderer.toolEnd("read_file", 5, false);
    renderer.flush();
    const out = clean(text());
    expect(out).toContain("└─");
    expect(out).toContain("├─");
  });

  it("renderer truncates long paths in headers to 48 chars", () => {
    const { renderer, text } = makeRenderer();
    const long = `/very/long/${"seg-".repeat(12)}file.ts`;
    renderer.toolStart("read_file", { path: long });
    renderer.toolEnd("read_file", 5, false);
    renderer.flush();
    const out = clean(text());
    expect(out).toContain("…");
    expect(out).toContain("file.ts");
    expect(out).not.toContain(long.slice(0, 20));
  });

  it("renderer prints group-head via beginStep", () => {
    const { renderer, text } = makeRenderer();
    renderer.beginStep(1, 2, 1200);
    renderer.flush();
    const out = clean(text());
    expect(out).toContain("──");
    expect(out).toContain("шаг 1");
  });

  it("renderer keeps tool errors on one line with a /verbose hint", () => {
    const { renderer, text } = makeRenderer();
    renderer.toolStart("bash", { command: "false" });
    renderer.meta("exit code 1: command failed\nmore noise\n");
    renderer.toolEnd("bash", 5, true);
    renderer.flush();
    const out = clean(text());
    expect(out).toContain("✗");
    expect(out).toContain("см. /verbose");
  });
});

describe("compact prompt", () => {
  it("inputPrompt is a blue ›", () => {
    const host = { config: {}, agent: {} } as unknown as ReplPromptHost;
    const prompt = clean(inputPrompt(host));
    expect(prompt).toContain("›");
    expect(prompt).not.toContain("Вы");
    expect(prompt).not.toContain("auto");
  });

  it("inputHint lists hotkeys", () => {
    const hint = clean(inputHint());
    expect(hint.length).toBeGreaterThan(0);
    expect(hint).toContain("Esc");
  });
});
