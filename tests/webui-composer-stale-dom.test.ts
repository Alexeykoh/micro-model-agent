// Аудит 2026-12-11 (MQ2WO9): ответ на POST /api/message приходит уже после
// переключения вкладки. Отвергнутый черновик не должен возвращаться в чужой
// композер, а отложенный showBusy снимается на turn_end.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="msgs" class="msgs"></div>
  <div class="input-area"><textarea id="inp"></textarea></div>
  <button id="sendBtn" type="button"></button>
`);

const g = globalThis as unknown as Record<string, unknown>;

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.start.label": "model",
    "web.start.session": "session",
    "web.input.queue_full": "queue full",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const composer = await import("../src/modules/webui/assets/js/session/composer.js");

type Dict = Record<string, unknown>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

function mountTab(id: string): Dict {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  const tab: Dict = { id, kind: "session", feed, draft: "", attachments: [] };
  store.tabs.tabs.push(tab);
  return tab;
}

let active: Dict | null = null;
let pendingReply: ((res: Response) => void) | null = null;

beforeEach(() => {
  store.tabs.tabs = [];
  store.tabs.activeTabId = null;
  store.tabs.liveTabId = null;
  store.tabs.attachments = [];
  win.document.getElementById("msgs")?.replaceChildren();
  const inp = win.document.getElementById("inp") as HTMLTextAreaElement;
  inp.value = "";
  pendingReply = null;
  g.fetch = (_url: string, _init?: unknown): Promise<Response> =>
    new Promise<Response>((resolve) => {
      pendingReply = resolve;
    });
  composer.initComposer({
    activeTab: () => active,
    setTabStatus: () => {},
    newChatTab: async () => {},
    markTabDead: () => {},
    openTab: () => {},
    closeTab: () => {},
    statusTitle: () => "",
  });
});

describe("composer: смена вкладки во время POST", () => {
  it("не возвращает отвергнутый черновик в чужой композер", async () => {
    const a = mountTab("A");
    const b = mountTab("B");
    active = a;
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    const inp = win.document.getElementById("inp") as HTMLTextAreaElement;

    composer.submitPrompt("hello from A");
    await flush(); // POST ушёл и ждёт ответа
    expect(pendingReply).not.toBeNull();

    // Пользователь переключился на B, пока запрос в полёте.
    active = b;
    store.tabs.activeTabId = "B";
    store.tabs.liveTabId = "B";

    pendingReply?.(new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    await flush();

    // Черновик не протёк в активный композер B, ошибка — в ленте A.
    expect(inp.value).toBe("");
    expect((a.feed as HTMLElement).textContent).toContain("boom");
    expect((b.feed as HTMLElement).textContent).not.toContain("boom");
  });

  it("при всё ещё активной вкладке черновик возвращается", async () => {
    const a = mountTab("A");
    active = a;
    store.tabs.activeTabId = "A";
    store.tabs.liveTabId = "A";
    // Свой ход уже бежит: сообщение не рисуется сразу (postedUser = null),
    // поэтому при отказе сервера черновик обязан вернуться в поле.
    store.session.runningSessionIds = ["A"];
    const inp = win.document.getElementById("inp") as HTMLTextAreaElement;

    composer.submitPrompt("keep me");
    await flush();
    pendingReply?.(new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
    await flush();

    expect(inp.value).toBe("keep me");
    store.session.runningSessionIds = [];
  });
});
