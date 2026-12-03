// Типы сессий: мета, сообщения, security-оверрайды.
import type { ContentPart } from "../../llm/provider";

/** Мета сессии. */
export interface SessionMeta {
  id: string;
  name: string;
  /** Стабильный бизнес-ID потока (`thr_…`, < 255, не сырой текст). P0 durable state. */
  threadId?: string;
  /** Происхождение `name`: дефолтное по дате, авто или ручное. */
  nameSource?: "default" | "auto" | "manual";
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  model: string;
  contextWindow: number;
  projectDir: string;
  /** История заархивирована в <id>.jsonl.gz через rotateOldSessions — живых сообщений нет. */
  rotated?: boolean;
  /**
   * Ключ интегратора (`chat_id`/`job key`/`doc_id`) — опц. Agent Service API.
   * Backward compatible; авторитетный маппинг хранит control plane (спека §5.1, Q5).
   */
  externalRef?: string;
  /** Security-оверрайды сессии: перекрывают глобальные настройки. */
  securityOverrides?: {
    maxFileOperations?: number;
    maxRecursionDepth?: number;
    rateLimits?: {
      maxRequestsPerMinute?: number;
      maxParallelTasks?: number;
    };
  };
}

/** Сообщение сессии (роль, контент, tool_calls, провенанс провайдера/модели). */
export interface SessionMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[];
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  timestamp: string;
  /** Провайдер, обслуживший сообщение (мультипровайдерный режим). */
  provider?: string;
  /** Модель, обслужившая сообщение. */
  model?: string;
  /** Сообщение пришло через динамическое перенаправление (steer). */
  steered?: boolean;
  /** id steered-сообщения (спека §5.3, INV-ST3). */
  steerId?: string;
}
