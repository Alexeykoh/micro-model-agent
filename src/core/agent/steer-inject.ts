import type { SteerPort, SteerEvent } from "../api/steer";
import type { ContentPart } from "../../llm/provider";

const imagePart = (data: string): ContentPart => ({ type: "image_url", image_url: { url: data } });

interface InjectDeps {
  port: SteerPort;
  sessionId: string;
  slog: { logUser(content: string, refs?: unknown[], steer?: { steerId: string }): void };
  contextManager: {
    addMessage(m: { role: "user"; content: string }): void;
    addPendingImage(part: ContentPart): void;
    setSteerTask?(text: string): void;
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
      d.contextManager.setSteerTask?.(item.text);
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
