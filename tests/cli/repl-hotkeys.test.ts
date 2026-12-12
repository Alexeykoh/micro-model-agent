import { describe, it, expect } from "vitest";
import { classifyKey } from "../../src/ui/line-editor-keys";
import { LineBuffer } from "../../src/ui/line-editor-buffer";
import {
  ReverseSearchController,
  searchHistory,
  searchPrompt,
  type SearchDeps,
} from "../../src/ui/line-editor-search";
import {
  handleSpecialKey,
  pickSession,
  resolveSession,
} from "../../src/cli/repl-keys";

function ctrlKey(name: string) {
  return { name, sequence: "", ctrl: true, meta: false };
}

function makeSearch(history: string[], lines: string[] = [""]) {
  const buf = new LineBuffer(history.slice(), 50, () => {});
  buf.lines = lines.slice();
  buf.row = 0;
  buf.col = buf.lines[0]?.length ?? 0;
  let prompt = "> ";
  let renders = 0;
  const deps: SearchDeps = {
    buf,
    getPrompt: () => prompt,
    setPrompt: (p: string) => {
      prompt = p;
    },
    render: () => {
      renders++;
    },
  };
  const search = new ReverseSearchController(deps);
  return { buf, search, promptOf: () => prompt, rendersOf: () => renders };
}

function makeKeysHost(opts?: {
  lines?: string[];
  sessions?: { id: string; name: string }[];
  active?: string | null;
  agentRunning?: boolean;
}) {
  const printed: string[] = [];
  const asked: { query: string; cb: (answer: string) => void }[] = [];
  let prompts = 0;
  const rl = {
    lines: opts?.lines ?? [""],
    question: (query: string, cb: (answer: string) => void) => {
      asked.push({ query, cb });
    },
    reset: () => {},
    prompt: () => {
      prompts++;
    },
  };
  const submitted: string[] = [];
  const host = {
    agentRunning: opts?.agentRunning ?? false,
    pendingClipboardImage: null,
    rl,
    agent: { shutdown: () => {} },
    output: { writeLine: (s: string) => void printed.push(s) },
    sessionManager:
      opts?.sessions === undefined
        ? undefined
        : {
            list: () => opts.sessions!,
            getActive: () => opts?.active ?? null,
          },
    lineDispatcher: {
      onLine: (line: string) => void submitted.push(line),
    },
  };
  return { host, printed, asked, submitted, promptsOf: () => prompts };
}

describe("REPL hotkeys: classification", () => {
  it("Ctrl+R classifies as ctrl/r (reverse-i-search)", () => {
    expect(classifyKey("\x12", ctrlKey("r"))).toEqual({ kind: "ctrl", op: "r" });
  });

  it("Ctrl+K still classifies as ctrl/k (kill-to-end fallback)", () => {
    expect(classifyKey("\x0b", ctrlKey("k"))).toEqual({ kind: "ctrl", op: "k" });
  });

  it("Ctrl+J stays a newline fallback", () => {
    expect(classifyKey("\n", ctrlKey("j"))).toEqual({ kind: "newline" });
  });
});

describe("reverse-i-search core", () => {
  it("searchHistory lists matches newest-first, case-insensitive", () => {
    const history = ["git status", "bun test", "Git commit", "ls"];
    expect(searchHistory(history, "git")).toEqual([2, 0]);
    expect(searchHistory(history, "")).toEqual([3, 2, 1, 0]);
    expect(searchHistory(history, "zzz")).toEqual([]);
  });

  it("searchPrompt shows the query in readline format", () => {
    expect(searchPrompt("git")).toBe("(reverse-i-search)`git': ");
  });
});

describe("ReverseSearchController", () => {
  it("Ctrl+R cycle starts from current buffer and steps to older matches", () => {
    const { buf, search, promptOf } = makeSearch(["foo one", "bar", "foo two"]);
    search.cycle(false);
    expect(search.active).toBe(true);
    expect(buf.lines).toEqual(["foo two"]);
    expect(promptOf()).toBe("(reverse-i-search)`': ");
    // Пустой запрос совпадает со всей историей: листаем от новых к старым.
    search.cycle(false);
    expect(buf.lines).toEqual(["bar"]);
    search.cycle(false);
    expect(buf.lines).toEqual(["foo one"]);
    search.cycle(false);
    expect(buf.lines).toEqual(["foo two"]);
  });

  it("typing narrows the query; Enter accepts and restores the prompt", () => {
    const { buf, search, promptOf } = makeSearch(["git status", "bun test"]);
    search.cycle(false);
    search.handleKey("git", { name: undefined });
    expect(buf.lines).toEqual(["git status"]);
    expect(promptOf()).toContain("git");
    const accepted = search.handleKey("\r", { name: "return" });
    expect(accepted).toBe(true);
    expect(search.active).toBe(false);
    expect(buf.lines).toEqual(["git status"]);
    expect(promptOf()).toBe("> ");
  });

  it("Esc cancels and restores the original buffer", () => {
    const { buf, search, promptOf } = makeSearch(["foo one", "bar"], ["draft"]);
    search.cycle(false);
    // Запрос "draft" ни с чем не совпал — в буфере сам запрос.
    expect(buf.lines).toEqual(["draft"]);
    expect(promptOf()).toBe("(reverse-i-search)`draft': ");
    search.handleKey("x", { name: undefined });
    expect(buf.lines).toEqual(["draftx"]);
    const swallowed = search.handleKey("", { name: "escape" });
    expect(swallowed).toBe(true);
    expect(search.active).toBe(false);
    expect(buf.lines).toEqual(["draft"]);
    expect(promptOf()).toBe("> ");
  });

  it("Ctrl+C cancels the search instead of interrupting", () => {
    const { search } = makeSearch(["foo"], ["draft"]);
    search.cycle(false);
    const swallowed = search.handleKey("\x03", ctrlKey("c"));
    expect(swallowed).toBe(true);
    expect(search.active).toBe(false);
  });

  it("unrelated keys exit the search and fall through to normal handling", () => {
    const { buf, search } = makeSearch(["foo"]);
    search.cycle(false);
    expect(search.active).toBe(true);
    const swallowed = search.handleKey("", { name: "left" });
    expect(swallowed).toBe(false);
    expect(search.active).toBe(false);
    expect(buf.lines).toEqual(["foo"]);
  });

  it("does not start in question mode", () => {
    const { search } = makeSearch(["foo"]);
    search.cycle(true);
    expect(search.active).toBe(false);
  });
});

describe("Ctrl+K session picker", () => {
  const sessions = [
    { id: "aaa111", name: "first" },
    { id: "bbb222", name: "second" },
  ];

  it("resolves by number, id prefix and name", () => {
    expect(resolveSession(sessions, "2")).toBe(sessions[1]);
    expect(resolveSession(sessions, "aaa")).toBe(sessions[0]);
    expect(resolveSession(sessions, "SECOND")).toBe(sessions[1]);
    expect(resolveSession(sessions, "nope")).toBeNull();
    expect(resolveSession(sessions, "9")).toBeNull();
  });

  it("falls through (false) without a session manager", () => {
    const { host } = makeKeysHost({ sessions: undefined });
    expect(handleSpecialKey(host as never, "", ctrlKey("k"))).toBe(false);
  });

  it("falls through (false) on a non-empty line (editor kill-to-end wins)", () => {
    const { host } = makeKeysHost({ lines: ["draft"], sessions });
    expect(handleSpecialKey(host as never, "", ctrlKey("k"))).toBe(false);
    expect(pickSession(host as never)).toBe(false);
  });

  it("does not trigger while the agent runs", () => {
    const { host, asked } = makeKeysHost({ sessions, agentRunning: true });
    expect(handleSpecialKey(host as never, "", ctrlKey("k"))).toBe(false);
    expect(asked).toEqual([]);
  });

  it("lists sessions and switches on number answer", () => {
    const { host, printed, asked, submitted } = makeKeysHost({ sessions });
    expect(handleSpecialKey(host as never, "", ctrlKey("k"))).toBe(true);
    expect(printed.join("\n")).toContain("second");
    expect(asked).toHaveLength(1);
    asked[0].cb("2");
    expect(submitted).toEqual(["/resume bbb222"]);
  });

  it("empty answer cancels without submitting", () => {
    const { host, asked, submitted } = makeKeysHost({ sessions });
    handleSpecialKey(host as never, "", ctrlKey("k"));
    asked[0].cb("   ");
    expect(submitted).toEqual([]);
  });

  it("unknown answer prints no_match without submitting", () => {
    const { host, asked, printed, submitted } = makeKeysHost({ sessions });
    handleSpecialKey(host as never, "", ctrlKey("k"));
    asked[0].cb("nope");
    expect(submitted).toEqual([]);
    expect(printed.join("\n")).toContain("nope");
  });

  it("empty session list prints the hint", () => {
    const { host, printed, asked } = makeKeysHost({ sessions: [] });
    expect(handleSpecialKey(host as never, "", ctrlKey("k"))).toBe(true);
    expect(asked).toEqual([]);
    expect(printed.length).toBeGreaterThan(0);
  });
});
