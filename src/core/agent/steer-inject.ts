import type { SteerPort, SteerEvent } from "../api/steer";
import type { AgentDeps } from "./deps";
import type { SessionLogger } from "../session-logger";

/** Готовый drain для LoopRunCtx: без порта — no-op, без дублирования кода в Agent. */
export function drainSteered(
  deps: Pick<AgentDeps, "steer" | "steerSessionId" | "steerEvents" | "contextManager" | "onDiagnostic">,
  slog: SessionLogger,
): Promise<number> {
  if (!deps.steer || !deps.steerSessionId || !deps.steerEvents) return Promise.resolve(0);
  return injectSteered({
    port: deps.steer,
    sessionId: deps.steerSessionId,
    slog,
    contextManager: deps.contextManager,
    emit: deps.steerEvents,
    onDegraded: (cause) =>
      deps.onDiagnostic?.({
        source: "core",
        operation: "steer.inject",
        kind: "degraded",
        cause,
        recoverable: true,
      }),
  });
}
import type { ContentPart } from "../../llm/provider";

const imagePart = (data: string): ContentPart => ({ type: "image_url", image_url: { url: data } });

// Steering-задача живёт рядом с инъекцией, а не в ContextManager: расширение
// ContextManager ломает гейт double-honesty и лимит 300 строк.
const steerTasks = new WeakMap<object, string>();

export function setSteerTask(contextManager: object, text: string): void {
  steerTasks.set(contextManager, text.trim().slice(0, 400));
}

export function steerTaskOf(contextManager: object): string {
  return steerTasks.get(contextManager) ?? "";
}

interface InjectDeps {
  port: SteerPort;
  sessionId: string;
  slog: { logUser(content: string, refs?: unknown[], steer?: { steerId: string }): void };
  contextManager: {
    addMessage(m: { role: "user"; content: string }): void;
    addPendingImage(part: ContentPart): void;
  };
  emit(e: SteerEvent): void;
  onDegraded(cause: string): void;
}

/** Логи → контекст → confirm → consume; между take и записью нет await (INV-ST7). */
export async function injectSteered(d: InjectDeps): Promise<number> {
  const items = d.port.take(d.sessionId); // atomic, synchronous
  for (const item of items) {
    try {
      for (const image of item.images) d.contextManager.addPendingImage(imagePart(image));
      d.slog.logUser(item.text, undefined, { steerId: item.id });
      setSteerTask(d.contextManager, item.text);
      d.contextManager.addMessage({ role: "user", content: item.text });
      d.port.confirm(item.id);
      d.emit({ action: "consume", sessionId: item.sessionId, id: item.id, clientId: item.clientId });
    } catch (err) {
      d.port.release(item.id);
      d.onDegraded(String(err));
    }
  }
  return items.length;
}
