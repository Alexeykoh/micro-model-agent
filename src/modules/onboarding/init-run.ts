// Поверхность-независимый движок онбординга: один набор ограничений на все хосты.
import { join } from "path";
import type { PromptBlock } from "../../core/types";
import { estimateTokens } from "../../llm/token-counter";
import { INIT_SYSTEM_PROMPT, INIT_TOOLS } from "./prompts";

/** Узкий срез агента и контекста тулов, нужен онбордингу. */
export interface InitAgent {
  pushPromptBlock(block: PromptBlock): void;
  removePromptBlock(block: PromptBlock): void;
}

export interface InitToolCtx {
  toolAllowlist?: readonly string[];
  writePathAllowlist?: readonly string[];
}

/**
 * Ставит гайд AGENTS.md и оба allowlist-а; возвращает функцию безусловного снятия.
 * Вызывающий ОБЯЗАН вызвать её в finally — раннер переживает несколько ходов.
 */
export function applyInitContext(agent: InitAgent, toolCtx: InitToolCtx, baseDir: string): () => void {
  const block: PromptBlock = {
    content: INIT_SYSTEM_PROMPT,
    source: "onboarding",
    label: "AGENTS.md guide",
    priority: "high",
    essential: true,
    estimatedTokens: estimateTokens(INIT_SYSTEM_PROMPT),
  };
  agent.pushPromptBlock(block);
  toolCtx.toolAllowlist = [...INIT_TOOLS];
  toolCtx.writePathAllowlist = [join(baseDir, "AGENTS.md")];
  return () => {
    agent.removePromptBlock(block);
    toolCtx.toolAllowlist = undefined;
    toolCtx.writePathAllowlist = undefined;
  };
}

/** Один ограниченный ход: снятие контекста гарантировано при любом исходе. */
export async function runInitTurn(
  deps: { agent: InitAgent; toolCtx: InitToolCtx; baseDir: string; runAgent?: (input: string) => Promise<void> },
  input: string,
  runAgent?: (input: string) => Promise<void>,
): Promise<void> {
  const run = runAgent ?? deps.runAgent;
  if (!run) throw new Error("runInitTurn: runAgent is required");
  const restore = applyInitContext(deps.agent, deps.toolCtx, deps.baseDir);
  try {
    await run(input);
  } finally {
    restore();
  }
}
