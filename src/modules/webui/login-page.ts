// Login-страница `mma web` для не-loopback/токен-режима.
//
// Сервер-рендер без inline-скриптов: CSP `script-src 'self'` не ослабляется.
// Форма шлёт `POST /api/auth` (form-urlencoded), сервер ставит HttpOnly-cookie
// и отвечает `303 → /`; токен в URL не попадает никогда.
import type { IncomingMessage, ServerResponse } from "node:http";
import { t } from "../../i18n/index";

/**
 * Document-навигация: GET/HEAD `/` (или `/index.html`) с `Accept: text/html`.
 * Только такой запрос получает login-страницу; API/SSE/статика — `401`.
 */
export function isDocumentNavigation(req: IncomingMessage, reqUrl: URL): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (reqUrl.pathname !== "/" && reqUrl.pathname !== "/index.html") return false;
  const accept = req.headers.accept;
  return typeof accept === "string" && accept.includes("text/html");
}

/** Экранирование текста для HTML-контекста (t() локальный, но не доверяем на слово). */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const PAGE_STYLE = [
  ":root{color-scheme:dark light;--bg:#0a0a0b;--fg:#d0cecc;--dim-a:#8a8686;--dim-b:#6a6666;--dim-c:#6a6666;--accent:#d0cecc}",
  "@media (prefers-color-scheme: light){:root{--bg:#f7f7f4;--fg:#1b1b19;--dim-a:#6a6a64;--dim-b:#8a8a84;--dim-c:#8a8a84;--accent:#1b1b19}}",
  "*{box-sizing:border-box}",
  "body{margin:0;min-height:100vh;background:var(--bg);color:var(--fg);font:14px/1.55 \"IBM Plex Mono\",ui-monospace,\"Cascadia Code\",\"JetBrains Mono\",Consolas,monospace}",
  ".shell{width:min(560px,92vw);margin:0 auto;padding:clamp(40px,12vh,110px) 0 48px}",
  ".brand{color:var(--dim-b);font-size:12px;letter-spacing:.08em;text-transform:lowercase}",
  "h1{margin:12px 0 4px;font-size:16px;font-weight:400;color:var(--fg)}",
  ".hint{margin:0 0 28px;color:var(--dim-a);font-size:13px;max-width:48ch}",
  "form{display:flex;flex-direction:column;gap:10px;max-width:420px}",
  "label{color:var(--dim-a);font-size:12px}",
  "input{width:100%;padding:9px 0;border:0;border-bottom:1px solid var(--dim-b);border-radius:0;background:transparent;color:inherit;font:inherit;outline:none}",
  "input:focus{border-bottom-color:var(--accent)}",
  "button{align-self:flex-start;margin-top:8px;padding:7px 14px;border:1px solid var(--dim-b);border-radius:0;background:transparent;color:var(--fg);font:inherit;cursor:pointer}",
  "button:hover{border-color:var(--accent);color:var(--accent)}",
  ".err{margin-top:14px;color:#e06c75;font-size:13px}",
  ".foot{margin-top:32px;color:var(--dim-c);font-size:12px}",
].join("");

/**
 * Экран входа не должен зависеть от неявного submit по Enter: в части
 * окружений (расширения, приватные режимы, автоматизация) он не срабатывает.
 * Явный обработчик — страховка; CSP `script-src 'self'` разрешает внешний файл.
 */
const LOGIN_SCRIPT = [
  "(() => {",
  "  const form = document.querySelector('form[action=\"/api/auth\"]');",
  "  const input = document.getElementById('token');",
  "  if (!form || !input) return;",
  "  form.addEventListener('keydown', (e) => {",
  "    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;",
  "    e.preventDefault();",
  "    form.requestSubmit();",
  "  });",
  "})();",
].join("\n");

/** Отдаёт скрипт страницы входа (только в токен-режиме). */
export function sendLoginScript(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(LOGIN_SCRIPT);
}

/**
 * Отдаёт login-страницу. `error` — показать сообщение о неверном токене и
 * ответить `401`; иначе `200`. Security-заголовки уже выставлены диспетчером.
 */
export function sendLoginPage(
  res: ServerResponse,
  opts: { error?: boolean } = {},
): void {
  const error = opts.error
    ? `<p class="err" role="alert">${escapeHtml(t("cli.web_login_error"))}</p>`
    : "";
  const body = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(t("cli.web_login_title"))}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    '<script src="/login.js" defer></script>',
    "</head>",
    "<body>",
    '<div class="shell">',
    '<div class="brand">mma · web</div>',
    `<h1>◇ ${escapeHtml(t("cli.web_login_title"))}</h1>`,
    `<p class="hint">${escapeHtml(t("cli.web_login_hint"))}</p>`,
    '<form method="post" action="/api/auth">',
    `<label for="token">${escapeHtml(t("cli.web_login_label"))}</label>`,
    '<input id="token" name="token" type="password" autocomplete="current-password" required autofocus>',
    `<button type="submit">${escapeHtml(t("cli.web_login_submit"))}</button>`,
    "</form>",
    error,
    `<p class="foot">${escapeHtml(t("cli.web_login_foot"))}</p>`,
    "</div>",
    "</body>",
    "</html>",
  ].join("");
  res.writeHead(opts.error ? 401 : 200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}
