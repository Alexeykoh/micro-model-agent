// Кнопка-щит в композере и широкое окно разбора DLP-фильтрации промпта.
import { afterEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom(`
  <div class="composer"><div class="composer-main">
    <textarea id="inp"></textarea>
    <button id="promptDlpBtn" type="button"></button>
  </div></div>
  <div id="subOverlay" class="overlay overlay-nested">
    <div class="modal modal-sub">
      <div class="modal-top"><span id="subTitle"></span><button id="closeSub" type="button"></button></div>
      <div id="subHost"></div>
    </div>
  </div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.dialog.close": "close",
    "web.dlp.prompt.btn": "DLP check before sending",
    "web.dlp.prompt.title": "DLP check before sending",
    "web.dlp.prompt.loading": "Checking prompt…",
    "web.dlp.prompt.error": "DLP check failed: {error}",
    "web.dlp.prompt.disabled": "DLP is disabled — the prompt will be sent as is.",
    "web.dlp.prompt.empty": "Nothing to check: the prompt is empty.",
    "web.dlp.prompt.blocked": "Sending will be blocked",
    "web.dlp.prompt.blocked_note": "Classes: {list}.",
    "web.dlp.prompt.clean": "Nothing will be filtered — the prompt goes as is.",
    "web.dlp.prompt.filtered": "DLP will change the prompt: {count}",
    "web.dlp.prompt.audit_only": "Audit only: {count} matches, text unchanged",
    "web.dlp.prompt.mixed": "Matches: {count}; masked: {masked}; blocked: {blocked}; audit: {audit}",
    "web.dlp.prompt.target": "Destination: {target}",
    "web.dlp.prompt.target_external": "external provider {host}",
    "web.dlp.prompt.target_local": "local provider {host}",
    "web.dlp.prompt.target_unknown": "active provider",
    "web.dlp.prompt.mode": "Policy mode: {mode}",
    "web.dlp.prompt.mode_enforce": "enforce",
    "web.dlp.prompt.mode_audit": "audit",
    "web.dlp.prompt.failclosed": "on failure: block",
    "web.dlp.prompt.pseudonymize": "pseudonymization",
    "web.dlp.prompt.result_title": "What will be sent to the model",
    "web.dlp.prompt.result_blocked": "Sending is aborted.",
    "web.dlp.prompt.breakdown_title": "What and how is filtered",
    "web.dlp.prompt.policy_title": "Policy by data class",
    "web.dlp.prompt.class_enabled": "enabled",
    "web.dlp.prompt.class_disabled": "off",
    "web.dlp.prompt.threshold": "threshold {value}",
    "web.dlp.prompt.count": "matches: {count}",
    "web.dlp.prompt.action.allow": "not filtered",
    "web.dlp.prompt.action.audit": "audit only",
    "web.dlp.prompt.action.redact": "masked",
    "web.dlp.prompt.action.block": "blocked",
    "web.dlp.prompt.hit_range": "chars {start}–{end}",
    "web.dlp.prompt.where": "prompt",
    "web.dlp.prompt.truncated": "+{count} more matches are not shown",
    "web.dlp.prompt.notice_truncated": "Longer than {limit} chars; only the first part was checked.",
    "web.dlp.prompt.no_hits": "No matches for enabled classes.",
    "web.dlp.card_preview": "masked: {preview}",
    "web.dlp.class.pii": "Personal data",
    "web.dlp.class.secret": "Secrets",
    "web.dlp.class.hiddenSecret": "Hidden secrets",
    "web.dlp.kind.email": "e-mail",
    "web.dlp.kind.key": "API key",
  },
};

const promptDlp = await import("../src/modules/webui/assets/js/session/prompt-dlp.js");
promptDlp.initPromptDlp();

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

const basePreview = {
  enabled: true,
  mode: "enforce",
  failClosed: true,
  pseudonymize: true,
  pathMode: "prefix",
  target: { kind: "provider", trusted: false, host: "api.openai.com" },
  blocked: false,
  blockedClasses: [],
  changed: true,
  audited: false,
  total: 1,
  stats: { pii: 1 },
  text: "check ‹PII› now",
  hits: [
    {
      dataClass: "pii",
      kind: "email",
      start: 6,
      end: 22,
      confidence: 0.9,
      action: "redact",
      replacement: "‹PII›",
      outText: "‹PII›",
    },
  ],
  hitsTruncated: 0,
  classes: [
    { dataClass: "pii", enabled: true, action: "redact", threshold: 0.4, count: 1 },
    { dataClass: "secret", enabled: false, action: "allow", threshold: 0.4, count: 0 },
  ],
  truncated: false,
};

async function clickAndWait(): Promise<void> {
  document.getElementById("promptDlpBtn")!.click();
  await new Promise((r) => setTimeout(r, 20));
}

const host = () => document.getElementById("subHost") as HTMLElement;

describe("DLP prompt preview UI", () => {
  it("кнопка-щит в композере и запрос с канонизированным текстом черновика", async () => {
    const btn = document.getElementById("promptDlpBtn") as HTMLElement;
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn.title).toBe("DLP check before sending");
    expect(btn.getAttribute("aria-label")).toBe("DLP check before sending");

    const calls = mockFetch(basePreview);
    (document.getElementById("inp") as HTMLTextAreaElement).value = "check a@b.test\r\nline";
    await clickAndWait();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      url: "/api/dlp/preview",
      body: { text: "check a@b.test\nline" },
    });
  });

  it("широкое окно показывает статус, маскированный текст и разбор", async () => {
    mockFetch(basePreview);
    (document.getElementById("inp") as HTMLTextAreaElement).value = "check a@b.test now";
    await clickAndWait();

    const root = host();
    expect(root.querySelector(".dlp-preview")).not.toBeNull();
    expect(root.querySelector(".dlp-prev-banner")?.classList.contains("filtered")).toBe(true);
    expect(root.textContent).toContain("DLP will change the prompt: 1");
    expect(root.textContent).toContain("Destination: external provider api.openai.com");
    expect(root.textContent).toContain("Policy mode: enforce");
    const mask = root.querySelector(".dlp-mask[data-class='pii']");
    expect(mask?.textContent).toBe("‹PII›");
    expect(root.textContent).not.toContain("a@b.test");
    expect(root.querySelector(".dlp-prev-hit .dlp-prev-act")?.textContent).toBe("masked");
    expect(root.textContent).toContain("chars 6–22");
    expect(root.querySelectorAll(".dlp-prev-classrow")).toHaveLength(2);
    expect(root.textContent).toContain("Hidden secrets");
    expect(root.textContent).toContain("not filtered");
  });

  it("блокировка показывается красным баннером и маркером [BLOCKED]", async () => {
    mockFetch({
      ...basePreview,
      blocked: true,
      blockedClasses: ["pii"],
      text: "check [BLOCKED] now",
      hits: [{ ...basePreview.hits[0], action: "block", replacement: "[BLOCKED]", outText: "[BLOCKED]" }],
      classes: [
        { dataClass: "pii", enabled: true, action: "block", threshold: 0.4, count: 1 },
      ],
    });
    (document.getElementById("inp") as HTMLTextAreaElement).value = "check a@b.test now";
    await clickAndWait();

    const root = host();
    expect(root.querySelector(".dlp-prev-banner")?.classList.contains("blocked")).toBe(true);
    expect(root.textContent).toContain("Sending will be blocked");
    expect(root.textContent).toContain("Classes: Personal data.");
    expect(root.querySelector(".dlp-mask")?.textContent).toBe("[BLOCKED]");
    expect(root.querySelector(".dlp-prev-hit .dlp-prev-act")?.textContent).toBe("blocked");
  });

  it("выключенный DLP и ошибка сети показываются явно", async () => {
    mockFetch({ ...basePreview, enabled: false, changed: false, total: 0, hits: [], text: "raw text" });
    (document.getElementById("inp") as HTMLTextAreaElement).value = "raw text";
    await clickAndWait();
    expect(host().textContent).toContain("DLP is disabled");
    expect(host().querySelector(".dlp-prev-text")?.textContent).toBe("raw text");

    mockFetch({ error: "boom" }, 500);
    (document.getElementById("inp") as HTMLTextAreaElement).value = "raw text";
    await clickAndWait();
    expect(host().textContent).toContain("DLP check failed: 500");
  });
});
