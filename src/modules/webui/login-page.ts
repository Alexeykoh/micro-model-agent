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
  ":root{color-scheme:light dark}",
  "*{box-sizing:border-box}",
  "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f0f10;color:#e8e8ea;font:15px/1.5 system-ui,sans-serif}",
  "main{width:min(360px,92vw);padding:28px;border:1px solid #2a2a2e;border-radius:12px;background:#171719}",
  "h1{margin:0 0 6px;font-size:18px;font-weight:600}",
  "p{margin:0 0 18px;color:#9a9aa2;font-size:13px}",
  "label{display:block;margin:0 0 6px;font-size:13px;color:#b8b8c0}",
  "input{width:100%;padding:10px 12px;border-radius:8px;border:1px solid #34343a;background:#0f0f10;color:inherit;font:inherit}",
  "input:focus{outline:2px solid #6d8cff;outline-offset:1px}",
  "button{margin-top:14px;width:100%;padding:10px 12px;border-radius:8px;border:0;background:#3b5bdb;color:#fff;font:inherit;font-weight:600;cursor:pointer}",
  "button:hover{background:#4c6ef5}",
  ".err{margin-top:12px;color:#ff8787;font-size:13px}",
].join("");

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
    "</head>",
    "<body>",
    "<main>",
    `<h1>${escapeHtml(t("cli.web_login_title"))}</h1>`,
    `<p>${escapeHtml(t("cli.web_login_hint"))}</p>`,
    '<form method="post" action="/api/auth">',
    `<label for="token">${escapeHtml(t("cli.web_login_label"))}</label>`,
    '<input id="token" name="token" type="password" autocomplete="current-password" required autofocus>',
    `<button type="submit">${escapeHtml(t("cli.web_login_submit"))}</button>`,
    "</form>",
    error,
    "</main>",
    "</body>",
    "</html>",
  ].join("");
  res.writeHead(opts.error ? 401 : 200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}
