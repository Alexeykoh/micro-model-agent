// Header, optional full request details and JSON copy for the "Provider request"
// popup (U20). Shows only what the snapshot already holds (post-DLP).
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Локальное время запроса; пустая строка — в старом снимке нет `ts`. */
export function formatRequestTime(ts: unknown): string {
  const ms = typeof ts === "number" ? ts : typeof ts === "string" ? Date.parse(ts) : NaN;
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}:${p(d.getSeconds())}`;
}

function kv(label: string, value: string): HTMLElement | null {
  if (!value) return null;
  const row = el("div", "req-kv");
  row.appendChild(el("span", "req-kv-k", label));
  row.appendChild(el("span", "req-kv-v", value));
  return row;
}

/** Детали самого запроса провайдеру (свёрнуты по умолчанию). */
function detailsNode(request: Dict): HTMLElement {
  const details = document.createElement("details");
  details.className = "req-details";
  const summary = document.createElement("summary");
  summary.appendChild(icon("info"));
  summary.appendChild(el("span", "", t("web.request.details")));
  details.appendChild(summary);
  const grid = el("div", "req-kv-grid");
  const add = (label: string, value: unknown): void => {
    const row = kv(label, typeof value === "string" ? value : value == null ? "" : String(value));
    if (row) grid.appendChild(row);
  };
  add(t("web.request.request_id"), str(request.requestId));
  const time = formatRequestTime(request.ts);
  if (time) add(t("web.request.time"), time);
  add(t("web.request.purpose"), str(request.purpose));
  add(t("web.request.model"), str(request.model));
  add(t("web.request.host"), str(request.providerHost));
  add(t("web.request.stream"), request.stream === true ? t("web.request.yes") : "");
  const params = request.params && typeof request.params === "object" ? (request.params as Dict) : {};
  if (Object.keys(params).length) {
    const pre = el("pre", "req-details-json", JSON.stringify(params, null, 2));
    const paramsRow = el("div", "req-kv req-kv-wide");
    paramsRow.appendChild(el("span", "req-kv-k", t("web.request.params")));
    paramsRow.appendChild(pre);
    grid.appendChild(paramsRow);
  }
  add(t("web.request.system_chars"), request.systemChars);
  if (request.systemClipped === true) add(t("web.request.system_clipped"), t("web.request.yes"));
  add(t("web.request.system_sha"), str(request.systemSha256));
  const messages = Array.isArray(request.messages) ? request.messages : [];
  add(t("web.request.messages_count"), messages.length);
  const clipped = messages.filter((m) => m && typeof m === "object" && (m as Dict).clipped === true).length;
  if (clipped > 0) add(t("web.request.clipped_count"), clipped);
  const tools = Array.isArray(request.tools) ? request.tools : [];
  add(t("web.request.tools_count"), tools.length);
  if (request.truncated === true) add(t("web.request.truncated_field"), t("web.request.yes"));
  details.appendChild(grid);
  return details;
}

/** Шапка: модель, хост, время, параметры вызова + опциональные детали. */
export function metaNode(request: Dict): HTMLElement {
  const head = el("div", "req-meta");
  const parts: string[] = [str(request.model)];
  if (str(request.providerHost)) parts.push(str(request.providerHost));
  if (request.stream === true) parts.push("stream");
  const titleRow = el("div", "req-title-row");
  titleRow.appendChild(el("div", "req-model", parts.filter(Boolean).join(" · ")));
  const time = formatRequestTime(request.ts);
  if (time) {
    const stamp = el("span", "req-time", time);
    stamp.title = t("web.request.time");
    titleRow.appendChild(stamp);
  }
  head.appendChild(titleRow);
  const params = (request.params && typeof request.params === "object" ? request.params : {}) as Dict;
  const chips = el("div", "req-params");
  const add = (label: string, value: unknown): void => {
    if (value === undefined || value === null || value === "") return;
    chips.appendChild(el("span", "req-chip", `${label} ${String(value)}`));
  };
  add("max_tokens", params.maxTokens);
  add("reasoning", params.reasoning ?? params.reasoningEffort);
  add("temperature", params.temperature);
  add("tool_choice", params.toolChoice);
  if (chips.childElementCount) head.appendChild(chips);
  head.appendChild(detailsNode(request));
  return head;
}

/** Кнопка «копировать JSON» как есть — для разбора инцидентов. */
export function copyRow(request: Dict): HTMLElement {
  const row = el("div", "req-actions");
  const btn = el("button", "linkbtn req-copy", t("web.request.copy"));
  btn.type = "button";
  btn.addEventListener("click", () => {
    try {
      const text = JSON.stringify(request, null, 2);
      const pending = navigator.clipboard?.writeText(text);
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
      btn.textContent = t("web.request.copied");
    } catch {
      /* clipboard недоступен — молча */
    }
  });
  row.appendChild(btn);
  return row;
}
