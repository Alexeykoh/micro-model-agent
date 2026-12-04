import type { SteerItem, SteerPort } from "../../core/api/steer";

const DEFAULT_ITEMS = 5;
const DEFAULT_BYTES = 20 * 1024 * 1024;

function sizeOf(i: SteerItem): number {
  return Buffer.byteLength(i.text, "utf8") + i.images.reduce((n, s) => n + Buffer.byteLength(s, "utf8"), 0);
}

export class SteerInbox implements SteerPort {
  private bySession = new Map<string, SteerItem[]>();
  private claimed = new Map<string, SteerItem>();

  constructor(private maxItems = DEFAULT_ITEMS, private maxBytes = DEFAULT_BYTES) {}

  private list(sessionId: string): SteerItem[] {
    let v = this.bySession.get(sessionId);
    if (!v) {
      v = [];
      this.bySession.set(sessionId, v);
    }
    return v;
  }

  push(item: SteerItem): "ok" | "full" {
    const list = this.list(item.sessionId);
    const bytes = list.reduce((n, i) => n + sizeOf(i), 0) + sizeOf(item);
    if (list.length >= this.maxItems || bytes > this.maxBytes) return "full";
    list.push(item);
    list.sort((a, b) => a.ts - b.ts);
    return "ok";
  }

  peek(sessionId: string): SteerItem[] {
    return [...this.list(sessionId)];
  }

  /** Atomic: remove + claim in one synchronous call (INV-ST7). */
  take(sessionId: string): SteerItem[] {
    const taken = this.bySession.get(sessionId)?.splice(0) ?? [];
    for (const i of taken) this.claimed.set(i.id, i);
    return taken;
  }

  confirm(id: string): void {
    this.claimed.delete(id);
  }

  release(id: string): void {
    const item = this.claimed.get(id);
    if (!item) return;
    this.claimed.delete(id);
    const list = this.list(item.sessionId);
    list.push(item);
    list.sort((a, b) => a.ts - b.ts); // restored item can never be dropped (INV-ST4)
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
    for (const [id, item] of this.claimed) if (item.sessionId === sessionId) this.claimed.delete(id);
  }
}
