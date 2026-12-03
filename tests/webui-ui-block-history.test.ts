// W3: plugin blocks live in `session.jsonl`, survive reload, update wins and
// remove leaves a tombstone that never reaches history.
import { describe, it, expect } from "vitest";
import { createWebUiBridge, UI_BLOCKS_PER_SESSION, type UiBridgeHost } from "../src/modules/webui/ui-bridge";
import { normalizeHistory } from "../src/modules/webui/session/history-api";
import type { SessionLogEntry } from "../src/modules/session/store";
import { UI_BLOCK_LIMITS } from "../src/modules/webui/ui-block-normalize";

function host(busyIds: string[] = []): UiBridgeHost & { log: SessionLogEntry[] } {
  const log: SessionLogEntry[] = [];
  return {
    clients: new Set(),
    uiBlocks: new Map(),
    pool: { busyIds: () => busyIds },
    log,
    logger: { logSilent: () => {} },
    sessionManager: {
      getActive: () => "S",
      appendLog: (entry: SessionLogEntry, _id?: string) => log.push(entry),
    },
  };
}

describe("webui ui_block journal", () => {
  it("emits, persists and replays a block", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather", "S");
    const id = bridge.emit({ kind: "kv", rows: [{ key: "city", value: "Oslo" }] });
    expect(id).toMatch(/^ub_/);
    expect(state.log).toHaveLength(1);
    expect(state.log[0]).toMatchObject({ type: "ui_block", module: "webui", plugin: "weather" });

    const history = normalizeHistory(state.log, 50, [], "S");
    expect(history).toHaveLength(1);
    expect(history[0].kind).toBe("ui_block");
    expect(history[0].block?.node).toEqual({ kind: "kv", rows: [{ key: "city", value: "Oslo" }] });
  });

  it("update wins and remove skips the block", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather", "S");
    const id = bridge.emit({ kind: "text", text: "v1" }) as string;
    expect(bridge.update(id, { kind: "text", text: "v2" })).toBe(true);

    let history = normalizeHistory(state.log, 50, [], "S");
    expect(history).toHaveLength(1);
    expect(history[0].block?.node).toEqual({ kind: "text", text: "v2" });

    expect(bridge.remove(id)).toBe(true);
    history = normalizeHistory(state.log, 50, [], "S");
    expect(history).toHaveLength(0);
    expect(state.uiBlocks.size).toBe(0);
  });

  it("returns null without a session and drops unknown node kinds", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather");
    expect(bridge.emit({ kind: "text", text: "x" })).toMatch(/^ub_/);

    state.sessionManager = { getActive: () => null };
    expect(bridge.emit({ kind: "text", text: "x" })).toBeNull();
    expect(bridge.emit({ kind: "unknown" } as never)).toBeNull();
  });

  it("rejects foreign updates and removals", () => {
    const state = host();
    const mine = createWebUiBridge(state).bind("mine", "S");
    const other = createWebUiBridge(state).bind("other", "S");
    const id = mine.emit({ kind: "text", text: "x" }) as string;
    expect(other.update(id, { kind: "text", text: "hijack" })).toBe(false);
    expect(other.remove(id)).toBe(false);
  });

  it("caps text and marks the block as truncated", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather", "S");
    bridge.emit({ kind: "text", text: "x".repeat(UI_BLOCK_LIMITS.text + 500) });
    const block = [...state.uiBlocks.values()][0];
    expect(block.truncated).toBe(true);
    expect(block.node.kind).toBe("text");
    if (block.node.kind === "text") expect(block.node.text.length).toBe(UI_BLOCK_LIMITS.text);
  });

  it("caps cards and keeps icons", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather", "S");
    const cards = Array.from({ length: 10 }, (_, i) => ({
      icon: "sun",
      title: "card " + i,
      value: "+" + i + "°",
    }));
    bridge.emit({ kind: "cards", columns: 9 as 3, cards });
    const node = [...state.uiBlocks.values()][0].node;
    expect(node.kind).toBe("cards");
    if (node.kind === "cards") {
      expect(node.cards.length).toBe(8);
      expect(node.columns).toBe(3);
      expect(node.cards[0].icon).toBe("sun");
    }
    expect([...state.uiBlocks.values()][0].truncated).toBe(true);
  });

  it("evicts the oldest block at the per-session cap", () => {
    const state = host();
    const bridge = createWebUiBridge(state).bind("weather", "S");
    const first = bridge.emit({ kind: "text", text: "first" }) as string;
    for (let i = 0; i < UI_BLOCKS_PER_SESSION; i++) {
      bridge.emit({ kind: "text", text: "n" + i }, { sessionId: "S" });
    }
    expect(state.uiBlocks.size).toBe(UI_BLOCKS_PER_SESSION);
    expect(state.uiBlocks.has(first)).toBe(false);
    const history = normalizeHistory(state.log, 1000, [], "S");
    expect(history.filter((h) => h.kind === "ui_block")).toHaveLength(UI_BLOCKS_PER_SESSION);
  });

  it("marks blocks emitted during a turn as deferred", () => {
    const payloads: string[] = [];
    const state = host(["S"]);
    state.clients.add({
      write: (chunk: string) => {
        payloads.push(chunk);
        return true;
      },
      end: () => {},
    } as never);
    const bridge = createWebUiBridge(state).bind("weather", "S");
    const id = bridge.emit({ kind: "text", text: "during" }) as string;
    let event = JSON.parse(payloads[payloads.length - 1].split("\n\n")[0].split("\ndata: ")[1]);
    expect(event).toMatchObject({ type: "ui_block", op: "add", blockId: id, deferred: true });

    bridge.update(id, { kind: "text", text: "updated" });
    event = JSON.parse(payloads[payloads.length - 1].split("\n\n")[0].split("\ndata: ")[1]);
    expect(event.deferred).toBe(true);

    // Outside the turn the same block is shown immediately.
    state.pool = { busyIds: () => [] };
    bridge.emit({ kind: "text", text: "after" });
    event = JSON.parse(payloads[payloads.length - 1].split("\n\n")[0].split("\ndata: ")[1]);
    expect(event.deferred).toBe(false);
  });
});
