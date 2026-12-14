import type { TurnOutputHost } from "../../src/core/agent/turn-output";

/**
 * Минимальный host для tool-less финала: только поля, которые читает
 * `finalizeWithoutTools`/`streamFinalAnswer`. Возвращает структурно
 * совместимый объект, чтобы тесты не рассыпали unsafe-касты по tests/core.
 */
export function makeFinalAnswerHost(chat: unknown): TurnOutputHost {
  return {
    deps: {
      config: { provider: { type: "openai-compat", baseUrl: "http://localhost/v1" }, session: { autoSave: false } },
      llmProvider: chat,
      logger: { diagnostic: () => {} },
      contextManager: {
        addMessage: () => {},
        getEstimatedTokens: () => 50,
        getActiveHistory: () => [],
      },
      pluginManager: { runOnText: (_c: unknown, chunk: string) => chunk },
      baseDir: "/tmp",
    },
    isShutdownRequested: () => false,
  } as unknown as TurnOutputHost;
}
