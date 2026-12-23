// DLP masks in the outgoing request snapshot: mapping hits onto system /
// messages / tools, highlighted masks, hover card and the symmetric
// request ↔ DLP transition. No originals or token ids anywhere (INV-DLP-M1…M4).
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="subOverlay">
    <div id="subTitle"></div>
    <div id="subHost"></div>
    <button id="closeSub" type="button"></button>
  </div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.dlp.title": "Data policy (DLP)",
    "web.dlp.total": "Redacted values: {count}",
    "web.dlp.kinds": "({list})",
    "web.dlp.hits_title": "Where exactly:",
    "web.dlp.hit_message": "message {n} · {role}",
    "web.dlp.hit_tool": "tool {tool}",
    "web.dlp.card_preview": "masked: {preview}",
    "web.dlp.class.path": "Hidden paths",
    "web.dlp.class.secret": "Hidden secrets",
    "web.dlp.kind.windows-abs": "absolute Windows path",
    "web.dlp.request.title": "Provider request",
    "web.request.title": "Provider request",
    "web.request.chars": "{count} chars",
    "web.request.messages": "Messages",
    "web.request.system": "system prompt ({count} chars)",
    "web.request.tools": "tools ({count})",
    "web.request.copy": "copy JSON",
  },
};

const masks = await import("../src/modules/webui/assets/js/feed/dlp-mask.js");
const egress = await import("../src/modules/webui/assets/js/feed/egress.js");
const popup = await import("../src/modules/webui/assets/js/sidebar/request-popup.js");
popup.initRequestPopup();

const request = {
  model: "m",
  params: {},
  system: "sys ‹PATH› path1",
  messages: [{ role: "user", text: "open src/a.ts now src/a.ts end" }],
  tools: [{ name: "read_file", description: "read src/a.ts now" }],
  truncated: false,
};

const hits = [
  {
    dataClass: "path",
    kind: "windows-abs",
    surface: "message",
    messageIdx: 0,
    role: "system",
    field: "content",
    start: 0,
    end: 10,
    replacement: "‹PATH›",
    outText: "<PATH:abc12345>",
  },
  {
    dataClass: "path",
    kind: "windows-abs",
    surface: "message",
    messageIdx: 1,
    role: "user",
    field: "content",
    start: 5,
    end: 13,
    replacement: "‹PATH›",
    outText: "src/a.ts",
  },
  {
    dataClass: "path",
    kind: "windows-abs",
    surface: "message",
    messageIdx: 1,
    role: "user",
    field: "content",
    start: 18,
    end: 26,
    replacement: "‹PATH›",
    outText: "src/a.ts",
  },
  {
    dataClass: "path",
    kind: "windows-abs",
    surface: "tool",
    tool: "read_file",
    field: "description",
    start: 5,
    end: 13,
    replacement: "‹PATH›",
    outText: "src/a.ts",
  },
];

const summary = {
  total: 4,
  stats: { path: 4 },
  kinds: { path: ["windows-abs"] },
  targets: [],
  hits,
};

beforeEach(() => {
  masks.hideMaskCard();
  document.getElementById("subHost")!.textContent = "";
});

describe("DLP mask mapping", () => {
  it("normalizeMaskText схлопывает token id, как снимок", () => {
    expect(masks.normalizeMaskText("<PATH:deadbeef>")).toBe("‹PATH›");
    expect(masks.normalizeMaskText("src/a.ts")).toBe("src/a.ts");
  });

  it("раскладывает находки по system, сообщениям (ранг без system) и тулам", () => {
    const mapped = masks.mapRequestMasks(request, masks.hitsOf(summary));
    expect(mapped.system).toHaveLength(1);
    expect(mapped.system[0].start).toBe(4);
    expect(mapped.system[0].text).toBe("‹PATH›");
    expect(mapped.messages).toHaveLength(1);
    expect(mapped.messages[0].map((s) => s.text)).toEqual(["src/a.ts", "src/a.ts"]);
    expect(mapped.messages[0][0].start).toBe(5);
    expect(mapped.messages[0][1].start).toBe(18);
    expect(mapped.tools.read_file).toHaveLength(1);
    expect(mapped.tools.read_file[0].start).toBe(5);
  });

  it("старые находки без outText сопоставляются по replacement, ненайденное пропускается", () => {
    const legacy = [
      {
        dataClass: "path",
        kind: "windows-abs",
        surface: "message",
        messageIdx: 0,
        role: "user",
        field: "content",
        start: 0,
        end: 4,
        replacement: "[PATH]",
      },
    ];
    const legacyReq = { system: "", messages: [{ role: "user", text: "x [PATH] y" }], tools: [] };
    const mapped = masks.mapRequestMasks(legacyReq, masks.hitsOf({ hits: legacy }));
    expect(mapped.messages[0]).toHaveLength(1);
    expect(mapped.messages[0][0].start).toBe(2);
    const missed = masks.mapRequestMasks(legacyReq, [
      { ...masks.hitsOf({ hits: legacy })[0], replacement: "[SECRET]" },
    ]);
    expect(missed.messages[0]).toHaveLength(0);
  });
});

describe("DLP mask UI", () => {
  it("рендерит маску и показывает hover-карточку со сниппетом", () => {
    const mapped = masks.mapRequestMasks(request, masks.hitsOf(summary));
    const activated: string[] = [];
    const frag = masks.renderMaskedText(request.messages[0].text, mapped.messages[0], {
      onActivate: (hit) => activated.push(hit.dataClass),
    });
    const host = document.createElement("pre");
    host.appendChild(frag);
    document.body.appendChild(host);
    const nodes = host.querySelectorAll<HTMLElement>(".dlp-mask");
    expect(nodes).toHaveLength(2);
    expect(nodes[0].getAttribute("data-class")).toBe("path");
    expect(nodes[0].textContent).toBe("src/a.ts");
    nodes[0].dispatchEvent(new win.MouseEvent("mouseenter"));
    const card = document.querySelector(".dlp-card") as HTMLElement | null;
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Hidden paths");
    expect(card?.textContent).toContain("absolute Windows path");
    expect(card?.textContent).toContain("message 2 · user");
    expect(card?.textContent).toContain("src/a.ts");
    expect(card?.querySelector(".dlp-card-snippet")?.textContent).toContain("open src/a.ts now");
    expect(card?.querySelector(".dlp-card-snippet mark")?.textContent).toBe("src/a.ts");
    expect(card?.querySelector(".dlp-card-range")?.textContent).toBe("content[5–13]");
    nodes[0].dispatchEvent(new win.MouseEvent("mouseleave"));
    expect(document.querySelector(".dlp-card")).toBeNull();
    nodes[0].click();
    expect(activated).toEqual(["path"]);
    host.remove();
  });

  it("карточка секрета показывает маскированный отпечаток, а не оригинал", () => {
    const hit = masks.hitsOf({
      hits: [
        {
          dataClass: "secret",
          kind: "key",
          surface: "message",
          messageIdx: 0,
          role: "user",
          field: "content",
          start: 0,
          end: 8,
          replacement: "[SECRET]",
          outText: "[SECRET]",
          preview: "sk-a…89",
        },
      ],
    })[0];
    const mapped = masks.mapRequestMasks(
      { system: "", messages: [{ role: "user", text: "key [SECRET]" }], tools: [] },
      [hit],
    );
    const host = document.createElement("div");
    host.appendChild(masks.renderMaskedText("key [SECRET]", mapped.messages[0]));
    document.body.appendChild(host);
    const mask = host.querySelector<HTMLElement>(".dlp-mask")!;
    mask.dispatchEvent(new win.MouseEvent("mouseenter"));
    const card = document.querySelector(".dlp-card") as HTMLElement | null;
    expect(card?.textContent).toContain("masked: sk-a…89");
    host.remove();
  });

  it("клик по маске открывает DLP на этой находке, клик по находке — запрос с фокусом", () => {
    popup.openRequestDialog(request, { egress: summary });
    const host = document.getElementById("subHost") as HTMLElement;
    const masksNodes = host.querySelectorAll<HTMLElement>(".dlp-mask");
    expect(masksNodes).toHaveLength(4);
    expect(host.querySelector(".dlp-mask")?.textContent).toBe("‹PATH›");
    expect(host.querySelector(".req-tool-desc .dlp-mask")?.textContent).toBe("src/a.ts");

    // Маска в сообщении → окно DLP с раскрытой секцией и фокусом на находке.
    masksNodes[1].click();
    expect(document.getElementById("subTitle")?.textContent).toBe("Data policy (DLP)");
    const focusedHit = host.querySelector<HTMLElement>(".dlp-hit-focus");
    expect(focusedHit).not.toBeNull();
    expect(focusedHit?.closest("details")?.hasAttribute("open")).toBe(true);
    expect(focusedHit?.textContent).toContain("message 2 · user");
    expect(focusedHit?.textContent).toContain("content[5–13]");

    // Находка DLP → снимок запроса с подсвеченной именно этой маской.
    focusedHit!.click();
    expect(document.getElementById("subTitle")?.textContent).toBe("Provider request");
    const focusedMask = host.querySelector<HTMLElement>(".dlp-mask-focus");
    expect(focusedMask).not.toBeNull();
    expect(focusedMask?.textContent).toBe("src/a.ts");
    expect(focusedMask?.getAttribute("data-hit-key")).toBe(
      focusedHit!.getAttribute("data-hit-key"),
    );
  });

  it("egressBadge запоминает последнюю сводку хода для поп-апа запроса", () => {
    egress.egressBadge(summary);
    expect(egress.lastEgressSummary()).toBe(summary);
  });
});
