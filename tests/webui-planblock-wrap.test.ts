// MD9WZB: длинный токен (URL/DSN) в шаге плана вылезал за ширину карточки и
// обрезался родительским overflow-x. Guard держит CSS-правила трёх точек
// рендера: .planblock .st (лента), .plan-step (сайдбар и trace-detail).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { setupHappyDom } from "./helpers/happy-dom";

const CSS = "src/modules/webui/assets/styles.css";
const LONG = "DATABASE_URL=postgresql+asyncpg://gymrat:gymrat@localhost:5432/gymrat";

function ruleBody(selector: string): string {
  const css = readFileSync(CSS, "utf8");
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return "";
  return css.slice(start, css.indexOf("}", start));
}

describe("план: перенос длинных токенов", () => {
  it("CSS .planblock .st переносит неразрывный текст и задаёт интерлиньяж", () => {
    const rule = ruleBody(".planblock .st");
    expect(rule, "нет правила .planblock .st").not.toBe("");
    expect(rule).toContain("overflow-wrap: anywhere");
    expect(rule).toMatch(/line-height:\s*1\.[3-9]/);
  });

  it("CSS .plan-step переносит неразрывный текст и задаёт интерлиньяж", () => {
    const rule = ruleBody(".plan-step");
    expect(rule, "нет правила .plan-step").not.toBe("");
    expect(rule).toContain("overflow-wrap: anywhere");
    expect(rule).toMatch(/line-height:\s*1\.[3-9]/);
  });

  it("карточка плана остаётся в пределах max-width", () => {
    expect(ruleBody(".planblock")).toContain("max-width: 480px");
  });
});

describe("план: длинный токен доходит до DOM без усечения", () => {
  const HTML = `<div id="plan"></div><div id="planCount"></div><div id="msgs"><div class="feed"></div></div>`;

  it("лента и сайдбар показывают DSN целиком", async () => {
    setupHappyDom(HTML);
    const store = await import("../src/modules/webui/assets/js/store");
    const { onPlan, renderPlan } = await import("../src/modules/webui/assets/js/feed/plan");
    const tabState = store.tabs as unknown as { tabs: unknown[]; activeTabId: string };
    const saved = tabState.tabs.slice();
    const savedActive = tabState.activeTabId;
    try {
      const feed = document.createElement("div");
      tabState.tabs.length = 0;
      tabState.tabs.push({ id: "ses_wrap", feed, state: {}, kind: "session" });
      tabState.activeTabId = "ses_other";

      onPlan({ sessionId: "ses_wrap", steps: [{ text: LONG }, { text: "шаг два" }], currentIndex: 0 });
      const card = feed.querySelector(".planblock .st");
      expect(card?.textContent).toContain(LONG);

      const tab = tabState.tabs[0] as { livePlan?: unknown };
      renderPlan(tab.livePlan);
      const step = document.querySelector("#plan .plan-step");
      expect(step?.textContent).toContain(LONG);
    } finally {
      tabState.tabs.length = 0;
      for (const t of saved) tabState.tabs.push(t);
      tabState.activeTabId = savedActive;
    }
  });
});
