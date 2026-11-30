// DOM-покрытие блока пользователя (`userBlock`): вложения — строкой над
// текстом, маркер `> ` остаётся на тексте, картинки vs файловые чипы.
// `bun test` не применяет vitest-докблок окружения — happy-dom вручную.
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    ...(i18n.I18N.dicts?.en as Record<string, string> | undefined),
    "web.card.attached_image": "attached image",
    "web.lightbox.close": "Close",
    "web.lightbox.open_tab": "Open in a new tab",
    "web.lightbox.copy": "Copy link",
    "web.lightbox.copied": "Link copied",
  },
};

const { userBlock } = await import("../src/modules/webui/assets/js/feed/core.js");

const IMG = "data:image/png;base64,AAAA";

describe("userBlock attachments", () => {
  it("stacks an image strip above the text", () => {
    const node = userBlock("look", [IMG]);
    const kids = [...node.children].map((c) => c.className);
    expect(kids[0]).toBe("u-attach");
    expect(kids[1]).toBe("u-text");
    expect(node.querySelector(".u-attach img.uimg")).toBeTruthy();
    expect(node.querySelector(".u-text")?.textContent).toBe("look");
  });

  it("renders multiple images and a file chip, in order", () => {
    const node = userBlock("x", [IMG, "/api/sessions/s1/images/a.png", "data:application/pdf;base64,AAAA"]);
    // data:image + relative `/api/.../a.png` resolve to thumbnails.
    expect(node.querySelectorAll(".uimg").length).toBe(2);
    const chips = node.querySelectorAll(".u-file");
    expect(chips.length).toBe(1);
    expect(chips[0].textContent).toContain("application/pdf");
  });

  it("renders just text without attachments", () => {
    const node = userBlock("hi");
    expect(node.querySelector(".u-attach")).toBeNull();
    expect(node.querySelector(".u-text")?.textContent).toBe("hi");
  });

  it("opens the lightbox when an attached image is clicked", () => {
    const node = userBlock("look", [IMG]);
    const img = node.querySelector(".uimg") as HTMLElement | null;
    expect(img).toBeTruthy();
    expect(img?.getAttribute("role")).toBe("button");
    expect(img?.getAttribute("tabindex")).toBe("0");

    img!.dispatchEvent(new win.Event("click", { bubbles: true }));

    const lb = win.document.body.querySelector(".lightbox") as HTMLElement | null;
    expect(lb).toBeTruthy();
    expect(lb!.hidden).toBe(false);
    expect(lb!.querySelector(".lb-img")?.getAttribute("src")).toBe(IMG);
    expect(lb!.querySelector(".lb-cap")?.textContent).toContain("attached image");

    (lb!.querySelector(".lb-close") as HTMLElement).dispatchEvent(new win.Event("click"));
    expect(lb!.hidden).toBe(true);
  });
});
