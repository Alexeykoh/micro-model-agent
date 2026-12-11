import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Гейт оформления бейджа коднейма: имя релиза должно читаться как отдельная
 * пилюля, а не как серый текст, прилипший к номеру версии. Та же история,
 * что и у git-чипов (INV-G4): одного `color` недостаточно — нужна коробка.
 */
const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CSS = readFileSync(join(REPO_ROOT, "src/modules/webui/assets/styles.css"), "utf-8");

setupHappyDom("");
const i18n = await import("../src/modules/webui/assets/js/i18n.js");
const { codenameTooltip } = await import(
  "../src/modules/webui/assets/js/feed/git-badges.js"
);

function ruleBody(selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  return m ? m[1] : null;
}

describe("release codename badge styling", () => {
  it("gives the codename a visible box, not just a text colour", () => {
    const body = ruleBody(".ws-line .ws-codename");
    expect(body, "правило .ws-line .ws-codename не найдено").not.toBeNull();
    expect(body, "бейдж без фона").toMatch(/background\s*:/);
    expect(body, "бейдж без рамки").toMatch(/border\s*:/);
    expect(body, "бейдж без скругления").toMatch(/border-radius\s*:/);
    expect(body, "бейдж без горизонтальных отступов").toMatch(/padding\s*:/);
  });

  it("uses the interface pill language and an accent colour", () => {
    const body = ruleBody(".ws-line .ws-codename") ?? "";
    expect(body).toMatch(/border-radius:\s*999px/);
    expect(body).toMatch(/font-size:\s*11px/);
    expect(body).toMatch(/color:\s*var\(--accent\)/);
  });
});

describe("release codename tooltip", () => {
  it("includes the name, version and the localised release description", () => {
    i18n.I18N.locale = "ru";
    i18n.I18N.dicts = {
      ru: {
        "web.env.codename_title": "{name} · релиз {version} — {description}",
        "web.release.0_26_6":
          "Акцент делается на улучшение mma serve и внедрение новых возможностей",
      },
    };
    expect(
      codenameTooltip({
        version: "0.26.6",
        codename: "Service way",
        releaseDescriptionKey: "web.release.0_26_6",
      }),
    ).toBe(
      "Service way · релиз 0.26.6 — Акцент делается на улучшение mma serve и внедрение новых возможностей",
    );
  });

  it("has no tooltip when the version has no codename", () => {
    expect(codenameTooltip({ version: "0.26.5" })).toBeUndefined();
  });
});
