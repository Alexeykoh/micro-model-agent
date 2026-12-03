export type SendMode = "strip" | "steer";

export interface SteerItem {
  id: string;
  clientId: string;
  sessionId: string;
  text: string;
  images: string[];
  ts: number;
}

export interface SteerEvent {
  action: "add" | "consume" | "fallback";
  sessionId: string;
  id: string;
  clientId: string;
  text?: string;
  images?: number;
  queueId?: string;
  overflow?: boolean;
}

/** Порт инбокса. `take` — единственный путь удаления, atomic; confirm/release идемпотентны. */
export interface SteerPort {
  push(item: SteerItem): "ok" | "full";
  peek(sessionId: string): SteerItem[];
  take(sessionId: string): SteerItem[];
  confirm(id: string): void;
  release(id: string): void;
  clear(sessionId: string): void;
}
