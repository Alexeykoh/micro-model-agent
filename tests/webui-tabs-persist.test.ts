// Inter-tab chat merging root cause: open-tab persistence used the shared
// `localStorage`, so every new browser tab restored the session set (and the
// active one) remembered by another tab. `sessionStorage` keeps the same F5
// semantics but is isolated per browser tab.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom();
const g = globalThis as unknown as Record<string, unknown>;
// Restore the exact pre-test global afterwards: leaving tab A's storage in
// place would leak this file's state into any later test in the same process.
const original = g.sessionStorage;
// The shared happy-dom helper wires `localStorage` but not `sessionStorage`;
// wire it here so swapping the global emulates two independent browser tabs.
const sharedLocal = win.localStorage;

const store = await import("../src/modules/webui/assets/js/store.js");
const persist = await import("../src/modules/webui/assets/js/session/tabs-persist.js");

const KEY = "mma-open-tabs";

/** A fresh per-tab storage: no data crosses between two of these. */
function freshStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function setTabs(ids: string[], active: string | null): void {
  store.tabs.tabs = ids.map((id) => ({ id, kind: "session", dead: false }));
  store.tabs.activeTabId = active;
}

let tabStorage: Storage;

beforeEach(() => {
  sharedLocal.clear();
  tabStorage = freshStorage();
  g.sessionStorage = tabStorage;
  setTabs([], null);
});

afterEach(() => {
  setTabs([], null);
  g.sessionStorage = original;
});

describe("open-tab persistence is scoped to one browser tab", () => {
  it("persists into sessionStorage, never into the shared localStorage", () => {
    setTabs(["s1", "s2"], "s2");
    persist.persistTabs();

    expect(JSON.parse(tabStorage.getItem(KEY) ?? "{}")).toEqual({
      ids: ["s1", "s2"],
      active: "s2",
    });
    expect(sharedLocal.getItem(KEY)).toBeNull();
  });

  it("does not leak ids/active between two tabs with separate sessionStorage", () => {
    // Tab A remembers its own sessions in its own sessionStorage.
    setTabs(["A-1", "A-2"], "A-2");
    persist.persistTabs();
    expect(persist.readSavedTabs()).toEqual({ ids: ["A-1", "A-2"], active: "A-2" });

    // Tab B starts with a fresh sessionStorage and must not see A's set.
    const tabB = freshStorage();
    g.sessionStorage = tabB;
    expect(persist.readSavedTabs()).toEqual({ ids: [], active: null });

    // B's own writes stay in B; A still reads its own set afterwards.
    setTabs(["B-1"], "B-1");
    persist.persistTabs();
    expect(persist.readSavedTabs()).toEqual({ ids: ["B-1"], active: "B-1" });
    g.sessionStorage = tabStorage;
    expect(persist.readSavedTabs()).toEqual({ ids: ["A-1", "A-2"], active: "A-2" });
  });
});
