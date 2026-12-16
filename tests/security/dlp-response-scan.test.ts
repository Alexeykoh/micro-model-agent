import { describe, expect, it } from "vitest";
import type { ChatOptions, Chunk, LLMProvider, Message, ToolDefinition } from "../../src/llm/provider";
import { createGuard, EgressBlockedError } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { DataPolicyConfig, GuardDiagnostic } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import { SanitizingProvider } from "../../src/modules/providers/sanitizing";

const ctx: PolicyContext = {
  baseDir: "C:\\work",
  home: "C:\\Users\\alex",
  hostname: "PC",
  username: "alex",
  env: {},
};

const external = (config: DataPolicyConfig = DEFAULT_DATA_POLICY, diags: GuardDiagnostic[] = []) =>
  createGuard({
    config,
    target: { kind: "provider", trusted: false, host: "api.openai.com" },
    ctx,
    onDiagnostic: (d) => diags.push(d),
  });

class FakeProvider implements LLMProvider {
  readonly model = "fake-model";
  readonly contextWindow = 8192;
  constructor(private readonly script: () => Chunk[]) {}
  countTokens(): number {
    return 1;
  }
  async listModels(): Promise<string[]> {
    return ["fake"];
  }
  async *chat(
    _messages: Message[],
    _tools?: ToolDefinition[],
    _signal?: AbortSignal,
    _options?: ChatOptions,
  ): AsyncIterable<Chunk> {
    for (const chunk of this.script()) yield chunk;
  }
}

async function collect(iterable: AsyncIterable<Chunk>): Promise<Chunk[]> {
  const out: Chunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

describe("response-side DLP", () => {
  it("masks secrets in provider output by default, leaves PII", () => {
    const g = external();
    const out = g.filterOutput!("api_key=sk-abcdefghij0123456789 phone +7 (912) 345-67-89");
    expect(out).not.toContain("sk-abcdefghij0123456789");
    expect(out).toContain("+7 (912) 345-67-89");
  });

  it("responseClasses adds PII masking and sensitiveTerms", () => {
    const config: DataPolicyConfig = {
      ...DEFAULT_DATA_POLICY,
      responseClasses: ["secret", "pii"],
      sensitiveTerms: ["ACME-42"],
    };
    const out = external(config).filterOutput!(
      "ACME-42 phone +7 (912) 345-67-89 api_key=sk-abcdefghij0123456789",
    );
    expect(out).not.toContain("ACME-42");
    expect(out).not.toContain("+7 (912) 345-67-89");
    expect(out).not.toContain("sk-abcdefghij0123456789");
  });

  it("masks hidden providerBlockGlobs paths in response", () => {
    const config: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, providerBlockGlobs: ["secret/**"] };
    const out = external(config).filterOutput!("open C:\\work\\secret\\a.txt now");
    expect(out).not.toContain("secret\\a.txt");
    expect(out).toContain("[PATH]");
  });

  it("responseScan=false leaves output untouched", () => {
    const config: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, responseScan: false };
    const src = "api_key=sk-abcdefghij0123456789";
    expect(external(config).filterOutput!(src)).toBe(src);
  });

  it("streams split secret across chunks without leaking and preserves done/usage", async () => {
    const diags: GuardDiagnostic[] = [];
    const inner = new FakeProvider(() => [
      { type: "text", content: "sk-abcdefghij" },
      { type: "text", content: "0123456789" },
      { type: "done", usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } },
    ]);
    const provider = new SanitizingProvider(inner, external(DEFAULT_DATA_POLICY, diags));
    const chunks = await collect(provider.chat([{ role: "user", content: "hi" }]));
    const text = chunks
      .filter((c) => c.type === "text")
      .map((c) => c.content ?? "")
      .join("");
    expect(text).not.toContain("sk-abcdefghij0123456789");
    expect(text).toContain("[SECRET]");
    expect(chunks.some((c) => c.type === "done" && c.usage?.totalTokens === 3)).toBe(true);
    expect(diags.some((d) => d.operation === "filterOutput")).toBe(true);
  });

  it("redacts secrets in reasoning and tool_call arguments", async () => {
    const inner = new FakeProvider(() => [
      { type: "reasoning", content: "key sk-abcdefghij0123456789" },
      {
        type: "tool_call",
        toolCall: {
          id: "t1",
          name: "run",
          arguments: '{"api_key":"sk-abcdefghij0123456789"}',
        },
      },
      { type: "done" },
    ]);
    const provider = new SanitizingProvider(inner, external());
    const chunks = await collect(provider.chat([{ role: "user", content: "hi" }]));
    expect(JSON.stringify(chunks)).not.toContain("sk-abcdefghij0123456789");
  });

  it("response scan failure honours failClosed", () => {
    const config = { ...DEFAULT_DATA_POLICY };
    Object.defineProperty(config, "responseClasses", {
      get() {
        throw new Error("response classifier exploded");
      },
    });
    expect(() => external(config).filterOutput!("hello")).toThrow(EgressBlockedError);
    const open = { ...DEFAULT_DATA_POLICY, failClosed: false };
    Object.defineProperty(open, "responseClasses", {
      get() {
        throw new Error("response classifier exploded");
      },
    });
    expect(external(open).filterOutput!("hello")).toBe("hello");
  });

  it("long output with secret across hold-back boundary is still redacted", async () => {
    const long = "x ".repeat(160);
    const inner = new FakeProvider(() => [
      { type: "text", content: `${long}sk-abcdefghij` },
      { type: "text", content: "0123456789" },
      { type: "done" },
    ]);
    const provider = new SanitizingProvider(inner, external());
    const chunks = await collect(provider.chat([{ role: "user", content: "hi" }]));
    const text = chunks
      .filter((c) => c.type === "text")
      .map((c) => c.content ?? "")
      .join("");
    expect(text).not.toContain("sk-abcdefghij0123456789");
    expect(text).toContain("[SECRET]");
    expect(text.startsWith(long.slice(0, 20))).toBe(true);
  });
});
