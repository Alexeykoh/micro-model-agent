// Поп-ап «Запрос провайдеру» (U20): что реально ушло в модель после DLP.
// Показывает system → messages → tools и параметры; оригиналов в снимке нет
// (проекция уже применена до сети), поэтому показывать можно как есть.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { api } from "../api.js";
import { openSubDialog } from "../subdialog.js";
import type { Dict } from "../core/store/types.js";
import {
  hitKey,
  hitsOf,
  mapRequestMasks,
  renderMaskedText,
  type MaskHit,
  type RequestMasks,
} from "../feed/dlp-mask.js";
import { lastEgressSummary, openDlpDialog } from "../feed/egress.js";

/** Последний показанный снимок: по нему работает переход из бейджа DLP (U21). */
let lastRequest: Dict | null = null;

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type MaskActivate = (hit: MaskHit) => void;

function maskedPre(text: string, spans: RequestMasks["system"], onActivate: MaskActivate): HTMLElement {
  const pre = el("pre", "req-text");
  pre.appendChild(renderMaskedText(text, spans, { onActivate: (hit) => onActivate(hit) }));
  return pre;
}

/** Список сообщений: индекс, роль, текст с подсвеченными DLP-масками. */
function messagesNode(
  request: Dict,
  focusIdx: number | undefined,
  masks: RequestMasks,
  onActivate: MaskActivate,
): HTMLElement {
  const list = el("div", "req-messages");
  const messages = Array.isArray(request.messages) ? request.messages : [];
  messages.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Dict;
    const row = el("div", "req-msg" + (idx === focusIdx ? " req-focus" : ""));
    row.dataset.idx = String(idx);
    const head = el("div", "req-msg-head");
    head.appendChild(el("span", "req-idx", String(idx + 1)));
    head.appendChild(el("span", "req-role", str(msg.role) || "user"));
    const text = str(msg.text);
    head.appendChild(el("span", "req-chars", t("web.request.chars", { count: text.length })));
    if (msg.clipped === true) head.appendChild(el("span", "req-clip", t("web.request.clipped")));
    row.appendChild(head);
    row.appendChild(maskedPre(text, masks.messages[idx] ?? [], onActivate));
    list.appendChild(row);
  });
  if (list.childElementCount === 0) list.appendChild(el("div", "detail", t("web.request.no_messages")));
  return list;
}

/** Дефиниции тулов: имя + описание, свёрнуто в details. */
function toolsNode(request: Dict, masks: RequestMasks, onActivate: MaskActivate): HTMLElement | null {
  const tools = Array.isArray(request.tools) ? request.tools : [];
  if (tools.length === 0) return null;
  const details = document.createElement("details");
  details.className = "req-tools";
  const summary = document.createElement("summary");
  summary.textContent = t("web.request.tools", { count: tools.length });
  details.appendChild(summary);
  for (const raw of tools) {
    if (!raw || typeof raw !== "object") continue;
    const tool = raw as Dict;
    const item = el("div", "req-tool");
    item.appendChild(el("b", "req-tool-name", str(tool.name)));
    const desc = str(tool.description);
    if (desc) {
      const descNode = el("div", "req-tool-desc");
      descNode.appendChild(
        renderMaskedText(desc, masks.tools[str(tool.name)] ?? [], { onActivate: (hit) => onActivate(hit) }),
      );
      item.appendChild(descNode);
    }
    details.appendChild(item);
  }
  return details;
}

/** Шапка: модель, хост, параметры вызова. */
function metaNode(request: Dict): HTMLElement {
  const head = el("div", "req-meta");
  const parts: string[] = [str(request.model)];
  if (str(request.providerHost)) parts.push(str(request.providerHost));
  if (request.stream === true) parts.push("stream");
  head.appendChild(el("div", "req-model", parts.filter(Boolean).join(" · ")));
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
  return head;
}

/** Кнопка «копировать JSON» как есть — для разбора инцидентов. */
function copyRow(request: Dict): HTMLElement {
  const row = el("div", "req-actions");
  const btn = el("button", "linkbtn req-copy", t("web.request.copy"));
  btn.type = "button";
  btn.addEventListener("click", () => {
    try {
      const text = JSON.stringify(request, null, 2);
      void navigator.clipboard?.writeText(text);
      btn.textContent = t("web.request.copied");
    } catch {
      /* clipboard недоступен — молча */
    }
  });
  row.appendChild(btn);
  return row;
}

/** Собрать тело поп-апа из снимка запроса. */
function requestBody(
  request: Dict,
  focus: RequestDialogFocus | undefined,
  masks: RequestMasks,
  onActivate: MaskActivate,
): HTMLElement {
  const wrap = el("div", "req-view");
  wrap.appendChild(metaNode(request));
  if (request.truncated === true) {
    wrap.appendChild(el("div", "req-truncated", t("web.request.truncated")));
  }
  const system = str(request.system);
  if (system) {
    const details = document.createElement("details");
    details.className = "req-system";
    details.open = system.length <= 1200 || masks.system.length > 0;
    const summary = document.createElement("summary");
    summary.textContent = t("web.request.system", { count: system.length });
    details.appendChild(summary);
    details.appendChild(maskedPre(system, masks.system, onActivate));
    wrap.appendChild(details);
  }
  wrap.appendChild(el("div", "req-section", t("web.request.messages")));
  wrap.appendChild(messagesNode(request, focus?.messageIdx, masks, onActivate));
  const tools = toolsNode(request, masks, onActivate);
  if (tools) wrap.appendChild(tools);
  wrap.appendChild(copyRow(request));
  return wrap;
}

export interface RequestDialogFocus {
  messageIdx?: number;
  /** Ключ находки DLP: подсветить именно эту маску. */
  hitKey?: string;
  /** Сводка DLP хода: откуда маски (иначе берётся последняя показанная). */
  egress?: unknown;
}

function egressFor(focus?: RequestDialogFocus): Dict | null {
  if (focus?.egress && typeof focus.egress === "object") return focus.egress as Dict;
  return lastEgressSummary();
}

function scrollToFocus(body: HTMLElement, focus?: RequestDialogFocus): void {
  if (focus?.hitKey) {
    for (const mask of body.querySelectorAll<HTMLElement>(".dlp-mask")) {
      if (mask.getAttribute("data-hit-key") !== focus.hitKey) continue;
      mask.classList.add("dlp-mask-focus");
      try {
        mask.scrollIntoView({ block: "nearest" });
      } catch {
        /* тестовый DOM без layout */
      }
      return;
    }
  }
  const idx = focus?.messageIdx;
  if (typeof idx !== "number") return;
  const node = body.querySelector(`.req-msg[data-idx="${idx}"]`);
  if (node instanceof HTMLElement) {
    try {
      node.scrollIntoView({ block: "nearest" });
    } catch {
      /* тестовый DOM без layout */
    }
  }
}

/** Открыть поп-ап снимка; `focus` подсвечивает маску/сообщение (U21). */
export function openRequestDialog(request: unknown, focus?: RequestDialogFocus): void {
  if (!request || typeof request !== "object") return;
  const data = request as Dict;
  lastRequest = data;
  const summary = egressFor(focus);
  const masks = mapRequestMasks(data, summary ? hitsOf(summary) : []);
  const onActivate: MaskActivate = (hit) => {
    if (summary) openDlpDialog(summary, hitKey(hit));
  };
  const body = requestBody(data, focus, masks, onActivate);
  openSubDialog(t("web.request.title"), body);
  scrollToFocus(body, focus);
}

/**
 * Запомнить последний снимок без открытия поп-апа: Trace получает
 * `llm_request` живьём, и переход из бейджа DLP (U21) должен работать, даже
 * если пользователь ещё не открывал сам снимок.
 */
export function rememberRequest(request: unknown): void {
  if (request && typeof request === "object") lastRequest = request as Dict;
}

/** Сбросить запомненный снимок при смене сессии (чужой запрос не показываем). */
export function clearRequestMemo(): void {
  lastRequest = null;
}

/** Снимок без живого события: последняя запись `llm_request` из журнала. */
async function fetchLastRequest(): Promise<Dict | null> {
  const sid = document.querySelector(".sb")?.getAttribute("data-sid") || "";
  if (!sid) return null;
  try {
    const r = await api<{ log?: Dict[] }>(
      "/api/sessions/" + encodeURIComponent(sid) + "/log?types=llm_request&limit=1",
    );
    const last = Array.isArray(r.data?.log) ? r.data.log[r.data.log.length - 1] : undefined;
    const request = last && typeof last.llmRequest === "object" ? last.llmRequest : null;
    return request && typeof request === "object" ? (request as Dict) : null;
  } catch {
    return null;
  }
}

/** Подключить переход из бейджа DLP (U21) к снимку запроса. */
export function initRequestPopup(): void {
  document.addEventListener("mma:open-request", (ev) => {
    const detail = (ev as CustomEvent).detail;
    const d = detail && typeof detail === "object" ? (detail as Dict) : {};
    const focus: RequestDialogFocus = {};
    if (typeof d.messageIdx === "number") focus.messageIdx = d.messageIdx;
    if (typeof d.hitKey === "string") focus.hitKey = d.hitKey;
    if (d.egress && typeof d.egress === "object") focus.egress = d.egress;
    // Снимок живьём (Trace уже видел `llm_request`) либо из журнала сессии:
    // после перезагрузки живых событий нет, а переход из бейджа обязан работать.
    if (lastRequest) {
      openRequestDialog(lastRequest, focus);
      return;
    }
    void fetchLastRequest().then((request) => {
      if (request) openRequestDialog(request, focus);
    });
  });
}
