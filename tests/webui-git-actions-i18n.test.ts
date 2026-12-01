// Гейт доступности строк git-действий + XSS-дисциплины вкладки Changes.
// Спека `2026-12-01-web-git-actions`: у каждой кнопки/ошибки есть ключ в en и ru,
// а вывод строится только textContent (никакого innerHTML).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getFlatDicts } from "../src/i18n/index";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GIT_UI = readFileSync(
  join(REPO_ROOT, "src/modules/webui/assets/js/sidebar/git.ts"),
  "utf-8",
);
const GIT_ACTIONS = readFileSync(
  join(REPO_ROOT, "src/modules/webui/assets/js/sidebar/git-actions.ts"),
  "utf-8",
);

const KEYS = [
  "web.git.stage",
  "web.git.unstage",
  "web.git.discard",
  "web.git.commit",
  "web.git.cancel",
  "web.git.commit_placeholder",
  "web.git.commit_title",
  "web.git.commit_body",
  "web.git.discard_title",
  "web.git.discard_body",
  "web.git.busy",
  "web.git.message_required",
  "web.git.message_too_long",
  "web.git.no_staged",
  "web.git.not_discardable",
  "web.git.action_failed",
  "web.git.err_busy",
  "web.git.err_approval",
  "web.git.err_daemon",
  "web.git.err_stale",
  "web.git.err_no_repo",
  "web.git.err_protected",
];

describe("Changes git actions i18n", () => {
  it("has every action/error string in both locales", () => {
    const dicts = getFlatDicts();
    for (const key of KEYS) {
      expect(typeof dicts.en[key], `${key} (en)`).toBe("string");
      expect(typeof dicts.ru[key], `${key} (ru)`).toBe("string");
      expect(dicts.en[key].trim().length, `${key} (en) empty`).toBeGreaterThan(0);
      expect(dicts.ru[key].trim().length, `${key} (ru) empty`).toBeGreaterThan(0);
    }
  });

  it("keeps the Changes tab DOM-only through textContent", () => {
    for (const [name, src] of [
      ["git.ts", GIT_UI],
      ["git-actions.ts", GIT_ACTIONS],
    ] as const) {
      expect(src, `${name} uses innerHTML`).not.toMatch(/\.innerHTML\s*=/);
      expect(src, `${name} builds markup strings`).not.toMatch(/insertAdjacentHTML|outerHTML\s*=/);
    }
  });

  it("talks to the server only through the two approval routes", () => {
    const paths = [...GIT_ACTIONS.matchAll(/api<[^>]*>\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(paths.sort()).toEqual(["/api/git/action", "/api/git/approve"]);
    expect(GIT_ACTIONS).toMatch(/approvalId/);
  });
});
