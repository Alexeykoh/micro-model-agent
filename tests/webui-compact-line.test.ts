import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf-8");
const ICONS = read("../src/modules/webui/assets/js/icons.ts");
const WRITE = read("../src/modules/webui/assets/js/settings/selectors-write.ts");
const PROVIDER = read("../src/modules/webui/assets/js/settings/provider-selector.ts");

describe("compact selectors wiring", () => {
  it("adds the Lucide ruler icon", () => {
    expect(ICONS).toMatch(/\bruler:\s*\[/);
  });
  it("uses the shared builder instead of visible label prefixes", () => {
    expect(WRITE).toContain('from "./selector-line.js"');
    expect(WRITE).toContain("setCompactLabel(");
    expect(WRITE).not.toContain('btn.textContent = label + ":"');
    expect(WRITE).toContain('leadingIcon("ruler")');
  });
  it("keeps the provider brand icon", () => {
    expect(PROVIDER).toContain("providerIcon(active?.type, value)");
    expect(PROVIDER).toContain("setCompactLabel(");
  });
});

const HTML = read("../src/modules/webui/assets/index.html");
const CSS = read("../src/modules/webui/assets/styles.css");

describe("compact composer markup", () => {
  it("separates selectors with `/` and keeps every menu", () => {
    expect(HTML).toContain('<span class="selector-sep" aria-hidden="true">/</span>');
    expect(HTML.match(/class="selector-sep"/g)).toHaveLength(3);
    for (const name of ["provider", "model", "context", "reasoning"]) {
      expect(HTML).toContain(`data-sel="${name}"`);
    }
    for (const id of ["selProviderMenu", "selModelMenu", "selContextMenu", "selReasoningMenu"]) {
      expect(HTML).toContain(`id="${id}"`);
    }
  });

  it("drops chip surfaces and keeps the phone one-row rule", () => {
    expect(CSS).toMatch(/\.selectors\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(CSS).toMatch(/\.selectors > \.sel > button\s*\{[^}]*background:\s*none/);
    expect(CSS).toContain("body.light .selectors > .sel > button { border: 0; }");
    expect(CSS).toMatch(/\.selectors > \.sel\[data-sel="model"\] \{ display: flex; align-items: center;/);
    expect(CSS).toMatch(/\.selectors > \.sel\[data-sel="model"\] > \.caps-chip \{ flex: none;/);
    expect(CSS).toMatch(/\.sel\[data-sel="model"\]\s*\{\s*flex:\s*1 1 0/);
  });

  it("spaces the first selector away from the mascot and always shows menu chevrons", () => {
    expect(CSS).toMatch(/\.selectors > \.composer-face \{[^}]*margin-right:\s*\d+px/);
    expect(CSS).toMatch(/\.selectors > \.speed-chip \{[^}]*margin-left:\s*\d+px/);
    expect(CSS).toMatch(/\.selectors > \.tools-btn \{[^}]*margin-left:\s*\d+px/);
    expect(CSS).not.toMatch(/\.selectors > \.sel > button > svg\.svg-icon:last-child \{[^}]*opacity:\s*0/);
  });

  it("keeps the send-mode toggle in the hint row under the send arrow", () => {
    expect(HTML.indexOf('id="hintEnter"')).toBeLessThan(HTML.indexOf('id="sendModeBtn"'));
    expect(HTML).not.toContain('id="hintMore"');
    expect(CSS).toMatch(/\.send-mode-btn\s*\{[^}]*margin-left:\s*auto/);
    expect(CSS).not.toMatch(/\.send-mode-btn\s*\{[^}]*border:\s*1px/);
  });

  it("keeps a dedicated hidden Stop button beside the send arrow", () => {
    expect(HTML).toContain('<button class="stop-btn" id="stopBtn" type="button" hidden>');
    expect(HTML.indexOf('id="stopBtn"')).toBeLessThan(HTML.indexOf('id="sendBtn"'));
    expect(CSS).toMatch(/\.composer \.stop-btn\s*\{[^}]*color:\s*var\(--yellow\)/);
    expect(CSS).toMatch(/\.composer \.stop-btn:disabled\s*\{[^}]*opacity:\s*\.5/);
    // Switching tabs must not leave an armed Stop control behind.
    const SWITCH = read("../src/modules/webui/assets/js/session/switch-state.ts");
    expect(SWITCH).toContain('"stopBtn"');
  });
});

describe("composer send-mode button", () => {
  const EN = JSON.parse(read("../src/i18n/en.json")) as Record<string, string>;
  const RU = JSON.parse(read("../src/i18n/ru.json")) as Record<string, string>;

  it("sits in the hint row as a borderless text control", () => {
    expect(CSS).toMatch(/\.send-mode-btn\s*\{[^}]*margin-left:\s*auto/);
    expect(CSS).not.toMatch(/\.send-mode-btn\s*\{[^}]*border:\s*1px/);
  });

  it("writes clear mode labels", () => {
    expect(EN["web.input.send_mode_strip_short"]).toBe("queue");
    expect(RU["web.input.send_mode_strip_short"]).toBe("в очередь");
    expect(EN["web.input.send_mode_steer_short"]).toBe("into turn");
    expect(RU["web.input.send_mode_steer_short"]).toBe("в ход");
    expect(RU["web.input.steering"]).toBe("в ходе");
    expect(EN).not.toHaveProperty("web.input.send_mode_chat_short");
    expect(RU).not.toHaveProperty("web.input.send_mode_chat_short");
  });
});
