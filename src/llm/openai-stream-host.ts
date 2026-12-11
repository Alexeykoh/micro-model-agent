/** Типы хоста стрима OpenAI-compatible провайдера (вынесено из openai-stream.ts). */
import type { Message, Chunk, ToolDefinition, ChatOptions } from "./provider";
import type { CacheReportFormat } from "../config/types";
import type { RetryConfig } from "./openai-config";
import type { RequestSetup } from "./openai-request";

export interface BodyInput {
  stream: boolean;
  maxTokens: number;
  messages: Message[];
  tools?: ToolDefinition[];
  options?: ChatOptions;
}

/** Всё, что стриму нужно от провайдера (без доступа к его приватным полям). */
export interface OpenAIStreamHost {
  model: string;
  baseUrl: string;
  cacheReport: CacheReportFormat;
  /** Нестандартное поле ответа с рассуждением (из `/models`). */
  reasoningField?: string;
  retryConfig: RetryConfig;
  idleTimeoutMs: number;
  debug: ((msg: string, meta?: Record<string, unknown>) => void) | null;
  maxTokensFor(options?: ChatOptions): number;
  buildBody(input: BodyInput): Record<string, unknown>;
  resolveSessionId(override?: string): string | undefined;
  requestSetup(signal?: AbortSignal, totalTimeoutMs?: number, overrideSessionId?: string): RequestSetup;
  fetchWithRetry(url: string, init: RequestInit): Promise<Response>;
  nonStreaming(
    messages: Message[],
    tools?: ToolDefinition[],
    signal?: AbortSignal,
    options?: ChatOptions,
    totalTimeoutMs?: number,
  ): Promise<Chunk[]>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
