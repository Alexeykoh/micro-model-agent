import { describe, it, expect, vi } from "vitest";
import { hasToolCallMarkup, stripToolCallMarkup } from "../../src/core/agent/final-answer-text";
import { finalizeWithoutTools } from "../../src/core/agent/turn-output";
import { createLoopState } from "../../src/core/agent/loop-state";
import { makeFinalAnswerHost } from "../helpers/final-answer-host";

function markupOnly(markup: string) {
  return () =>
    (async function* () {
      yield { type: "text" as const, content: markup };
      yield { type: "done" as const, finishReason: "stop" as const };
    })();
}

function status(text: string) {
  return () =>
    (async function* () {
      yield { type: "text" as const, content: text };
      yield { type: "done" as const, finishReason: "stop" as const };
    })();
}

const tokenTrackerStub = {
  beginIteration: () => ({ promptBefore: 0, completionBefore: 0 }),
  recordApiUsage: () => {},
  addCompletionChars: () => {},
  logUsage: () => {},
};

describe("tool-call markup in a forced final", () => {
  it("strips a closed tool-call block and keeps the status", () => {
    const text = 'Готово.\n<tool_call><function=browser>{"action":"open"}</function></tool_call>';
    expect(hasToolCallMarkup(text)).toBe(true);
    expect(stripToolCallMarkup(text)).toBe("Готово.");
  });

  it("detects function and pipe-tag variants", () => {
    expect(hasToolCallMarkup('<function=read_file>{"path":"a"}</function>')).toBe(true);
    expect(stripToolCallMarkup("статус <|tool_call|>")).toBe("статус");
    expect(hasToolCallMarkup("обычный текст без вызовов")).toBe(false);
  });

  it("retries once when the tool-less answer is only a tool-call block", async () => {
    const chat = { chat: vi.fn() };
    chat.chat.mockImplementationOnce(markupOnly('<tool_call><function=browser>{"action":"open"}</function></tool_call>'));
    chat.chat.mockImplementationOnce(status("Сделано: 6/8 шагов. Осталось: проверка в браузере."));
    const state = createLoopState();
    state.iteration = 3;
    const chunks: string[] = [];
    const text = await finalizeWithoutTools(makeFinalAnswerHost(chat), state, tokenTrackerStub, (c) => chunks.push(c));
    expect(chat.chat).toHaveBeenCalledTimes(2);
    expect(text).toContain("Сделано: 6/8");
    expect(text).not.toContain("<tool_call>");
    expect(chunks.join("")).not.toContain("<tool_call>");
    expect(state.finalAnswerAccepted).toBe(true);
  });

  it("accepts a status that also contains a tool-call block in one call", async () => {
    const chat = { chat: vi.fn() };
    chat.chat.mockImplementationOnce(
      status("Сделано: схемы. <tool_call><function=x>{}</function></tool_call> Осталось: тест."),
    );
    const state = createLoopState();
    const text = await finalizeWithoutTools(makeFinalAnswerHost(chat), state, tokenTrackerStub);
    expect(chat.chat).toHaveBeenCalledTimes(1);
    expect(text).toContain("Сделано: схемы.");
    expect(text).toContain("Осталось: тест.");
  });

  it("treats a repeated markup-only answer as empty", async () => {
    const chat = { chat: vi.fn() };
    chat.chat.mockImplementation(markupOnly('<tool_call><function=x>{}</function></tool_call>'));
    const state = createLoopState();
    const text = await finalizeWithoutTools(makeFinalAnswerHost(chat), state, tokenTrackerStub);
    expect(chat.chat).toHaveBeenCalledTimes(2);
    expect(text).toBe("");
    expect(state.finalAnswerAccepted).toBe(false);
  });
});
