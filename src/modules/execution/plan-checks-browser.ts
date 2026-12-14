/**
 * `browser:`-контракт шага: headless-проба страницы на `done`.
 *
 * Отдельный файл — `plan-checks.ts` на потолке размера (правило 6). Редирект
 * (например, на `/login`, потому что у пробы нет сессии пользователя) — не
 * доказательство поломки: шаг не блокируется, модель просят подтвердить
 * страницу инструментом browser.
 */
import { t } from "../../i18n/index";
import type { ToolResult } from "../../tools/types";
import type { NetworkSecurityConfig } from "../../config/types";
import { runBrowserCheck, type BrowserProbeLauncher } from "./browser-check";

export async function checkBrowserContract(
  url: string,
  check: string | undefined,
  stepId: number,
  opts: {
    browserLauncher?: BrowserProbeLauncher;
    networkSecurity?: NetworkSecurityConfig;
  },
): Promise<{ note: string; blocked: ToolResult | null }> {
  const res = await runBrowserCheck(url, {
    ...(opts.browserLauncher ? { launcher: opts.browserLauncher } : {}),
    ...(opts.networkSecurity ? { networkSecurity: opts.networkSecurity } : {}),
  });
  if (res.ok) {
    return {
      note: `\n${t("plan.browser_ok", { check: check || "", detail: res.line })}`,
      blocked: null,
    };
  }
  if (res.inconclusive && res.redirectedTo) {
    return {
      note: `\n${t("plan.browser_inconclusive", { step: String(stepId), to: res.redirectedTo })}`,
      blocked: null,
    };
  }
  return {
    note: "",
    blocked: {
      success: false,
      output: t("plan.browser_failed", {
        step: String(stepId),
        check: check || "",
        detail: `${res.line}; ${res.reason || "failed"}`,
      }),
    },
  };
}
