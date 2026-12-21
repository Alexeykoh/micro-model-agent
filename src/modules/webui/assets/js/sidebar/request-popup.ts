// Поп-ап «Запрос провайдеру» (U20): что реально ушло в модель после DLP.
// Показывает system → messages → tools и параметры; оригиналов в снимке нет
// (проекция уже применена до сети), поэтому показывать можно как есть.
// Разметка тела и фильтры — `request-view.ts`, шапка/детали — `request-meta.ts`.
import { t } from "../i18n.js";
import { api } from "../api.js";
import { openSubDialog } from "../subdialog.js";
import type { Dict } from "../core/store/types.js";
import {
  hitKey,
  hitsOf,
  mapRequestMasks,
  type MaskHit,
} from "../feed/dlp-mask.js";
import { lastEgressSummary, openDlpDialog } from "../feed/egress.js";
import { buildRequestBody, type RequestViewFocus } from "./request-view.js";

/** Последний показанный снимок: по нему работает переход из бейджа DLP (U21). */
let lastRequest: Dict | null = null;

export interface RequestDialogFocus extends RequestViewFocus {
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
  const onActivate = (hit: MaskHit): void => {
    if (summary) openDlpDialog(summary, hitKey(hit));
  };
  const body = buildRequestBody(data, masks, {
    onActivate,
    focus,
    ...(summary ? { onOpenDlp: () => openDlpDialog(summary) } : {}),
  });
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
