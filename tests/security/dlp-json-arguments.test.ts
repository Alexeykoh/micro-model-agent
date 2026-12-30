/**
 * DLP: аргументы тулов — JSON-строка (`function.arguments`). Редакция обязана
 * работать со значениями внутри JSON, а не с экранированным текстом: иначе
 * путь `C:\\Users\\X` попадает в карту токенов с двойными слэшами, а
 * ре-гидратация в аргументы удваивает их на каждом ходу (INV-D5, INV-D8).
 */
import { describe, expect, it } from "vitest";
import type { ChatOptions, Chunk, LLMProvider, Message, ToolDefinition } from "../../src/llm/provider";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { SanitizingProvider } from "../../src/modules/providers/sanitizing";

const CONFIG_DIR = "C:\\Users\\Alexe\\.mma";
const winCtx: PolicyContext = {
  baseDir: "E:\\LLM",
  home: "C:\\Users\\Alexe",
  hostname: "meza",
  username: "Alexe",
  platform: "win32",
  workspaceRoots: [CONFIG_DIR],
};

function guard() {
  return createGuard({
    config: { ...DEFAULT_DATA_POLICY },
    target: { kind: "provider", trusted: false, host: "opencode.ai" },
    ctx: winCtx,
  });
}

type Guard = ReturnType<typeof guard>;

function assistantCall(args: string): Message {
  return {
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "list_dir", arguments: args },
      },
    ],
  };
}

function projectArgs(g: Guard, args: string): string {
  const out = g.sanitizeChat([assistantCall(args)]).messages as Array<{
    tool_calls?: Array<{ function?: { arguments?: string } }>;
  }>;
  return String(out[0]?.tool_calls?.[0]?.function?.arguments ?? "");
}

function projectText(g: Guard, content: string): string {
  const out = g.sanitizeChat([{ role: "user", content }]).messages as Array<{ content: string }>;
  return String(out[0]?.content ?? "");
}

function tokenIn(cell: unknown): string {
  return typeof cell === "string" ? cell : "";
}

/** Фейковый провайдер: запоминает исходящие сообщения и возвращает script. */
class FakeProvider implements LLMProvider {
  readonly model = "fake-model";
  readonly contextWindow = 8192;
  seen: Message[] = [];
  constructor(private readonly script: (seen: Message[]) => Chunk[]) {}
  countTokens(): number {
    return 1;
  }
  async listModels(): Promise<string[]> {
    return ["fake-model"];
  }
  async *chat(
    messages: Message[],
    _tools?: ToolDefinition[],
    _signal?: AbortSignal,
    _options?: ChatOptions,
  ): AsyncIterable<Chunk> {
    this.seen = messages;
    for (const chunk of this.script(messages)) yield chunk;
  }
}

async function collect(iterable: AsyncIterable<Chunk>): Promise<Chunk[]> {
  const out: Chunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

describe("DLP tool_call arguments: JSON-значения, а не экранированный текст", () => {
  it("токен пути в аргументах хранит реальное значение пути (без двойных слэшей)", () => {
    const g = guard();
    const args = JSON.stringify({ path: CONFIG_DIR });
    const out = projectArgs(g, args);
    expect(() => JSON.parse(out)).not.toThrow();
    const parsed = JSON.parse(out) as { path: unknown };
    const token = tokenIn(parsed.path);
    expect(token).toMatch(/^<PATH:[0-9a-f]+>$/);
    expect(out).not.toContain("Users");
    expect(g.rehydrateArgs(token)).toBe(CONFIG_DIR);
  });

  it("один и тот же путь даёт один токен в системном тексте и в аргументах тула", () => {
    const g = guard();
    const fromText = projectText(g, `Config dir: ${CONFIG_DIR} (env MMA_CONFIG_DIR)`);
    const textToken = tokenIn(fromText.match(/<PATH:[0-9a-f]+>/)?.[0]);
    const fromArgs = projectArgs(g, JSON.stringify({ path: CONFIG_DIR }));
    const argsToken = tokenIn((JSON.parse(fromArgs) as { path: unknown }).path);
    expect(textToken).toMatch(/^<PATH:[0-9a-f]+>$/);
    expect(argsToken).toBe(textToken);
  });

  it("несколько путей и спецсимволы: JSON валиден, значения восстанавливаются", () => {
    const g = guard();
    const args = JSON.stringify({
      path: CONFIG_DIR,
      nested: { paths: [`${CONFIG_DIR}\\config\\core.json`, "\\\\server\\share\\a.txt"] },
      content: "line1\n\"quoted\" \\ slash",
      n: 3,
      flag: true,
    });
    const out = projectArgs(g, args);
    expect(out).not.toContain("Users");
    expect(out).not.toContain("server");
    const parsed = JSON.parse(out) as {
      path: string;
      nested: { paths: string[] };
      content: string;
      n: number;
      flag: boolean;
    };
    const tokens = [parsed.path, ...parsed.nested.paths];
    expect(tokens.every((t) => /^<PATH:[0-9a-f]+>$/.test(t))).toBe(true);
    expect(g.rehydrateArgs(tokens[0])).toBe(CONFIG_DIR);
    expect(g.rehydrateArgs(tokens[1])).toBe(`${CONFIG_DIR}\\config\\core.json`);
    expect(g.rehydrateArgs(tokens[2])).toBe("\\\\server\\share\\a.txt");
    expect(parsed.content).toBe("line1\n\"quoted\" \\ slash");
    expect(parsed.n).toBe(3);
    expect(parsed.flag).toBe(true);
  });

  it("workspace-путь в аргументах по-прежнему становится относительным", () => {
    const g = guard();
    const out = projectArgs(g, JSON.stringify({ path: "E:\\LLM\\src\\a.ts" }));
    expect(JSON.parse(out)).toEqual({ path: "src/a.ts" });
    expect(out).not.toContain("<PATH:");
  });

  it("битый JSON аргументов не роняет редакцию и не светит путь", () => {
    const g = guard();
    const raw = '{"path":"C:\\\\Users\\\\Alexe\\\\.mma"';
    expect(() => projectArgs(g, raw)).not.toThrow();
    const out = projectArgs(g, raw);
    expect(out).not.toContain("Users");
  });

  it("повторная проекция уже отредактированных аргументов — no-op (идемпотентность)", () => {
    const g = guard();
    const once = projectArgs(g, JSON.stringify({ path: CONFIG_DIR }));
    const twice = projectArgs(g, once);
    expect(twice).toBe(once);
  });

  it("pseudonymize=false: [PATH] внутри JSON остаётся валидным JSON", () => {
    const g = createGuard({
      config: { ...DEFAULT_DATA_POLICY, pseudonymize: false },
      target: { kind: "provider", trusted: false, host: "opencode.ai" },
      ctx: winCtx,
    });
    const out = projectArgs(g, JSON.stringify({ path: CONFIG_DIR }));
    expect(JSON.parse(out)).toEqual({ path: "[PATH]" });
    expect(out).not.toContain("Users");
  });
});

describe("DLP rehydrate: цикл «проекция → эхо токена → ре-гидратация» идемпотентен", () => {
  it("10 ходов подряд не удваивают слэши и не меняют аргументы", async () => {
    const g = guard();
    const originalArgs = JSON.stringify({ path: CONFIG_DIR });
    const history: Message[] = [{ role: "user", content: `list ${CONFIG_DIR}` }];
    history.push(assistantCall(originalArgs));
    const tokensSeen: string[] = [];

    for (let turn = 0; turn < 10; turn++) {
      const inner = new FakeProvider((seen) => {
        const last = seen[seen.length - 1];
        const raw = last?.tool_calls?.[0]?.function?.arguments ?? "";
        const token = (JSON.parse(raw) as { path: string }).path;
        tokensSeen.push(token);
        return [
          {
            type: "tool_call",
            toolCall: { id: `call_${turn}`, name: "list_dir", arguments: JSON.stringify({ path: token }) },
          },
          { type: "done" },
        ];
      });
      const provider = new SanitizingProvider(inner, g);
      const chunks = await collect(provider.chat(history));
      const outbound = JSON.stringify(inner.seen);
      expect(outbound).not.toContain("Users");
      expect(outbound).not.toContain("C:\\\\\\\\");
      const call = chunks.find((c) => c.type === "tool_call");
      const nextArgs = String(call?.toolCall?.arguments ?? "");
      expect(nextArgs).toBe(originalArgs);
      expect(JSON.parse(nextArgs)).toEqual({ path: CONFIG_DIR });
      history.push(assistantCall(nextArgs));
    }

    expect(tokensSeen.every((t) => /^<PATH:[0-9a-f]+>$/.test(t))).toBe(true);
    expect(new Set(tokensSeen).size).toBe(1);
  });
});
