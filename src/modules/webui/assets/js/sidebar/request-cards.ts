// Collapsible message / system-prompt cards for the "Provider request" popup.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";
import type { MaskSpan } from "../feed/dlp-mask.js";
import { maskedPre, roleBadge, type MaskActivate } from "./request-render.js";
import { str } from "./request-meta.js";

function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? flat.slice(0, 157) + "…" : flat;
}

/** Шапка карточки: шеврон, бейдж роли, индекс, символы, «обрезано», превью. */
export function cardHead(
  role: string,
  idxLabel: string,
  text: string,
  open: boolean,
  clipped: boolean,
): HTMLButtonElement {
  const head = document.createElement("button");
  head.type = "button";
  head.className = "req-msg-head";
  head.setAttribute("aria-expanded", String(open));
  const chev = el("span", "req-chev");
  chev.appendChild(icon(open ? "chevron-down" : "chevron-right"));
  head.appendChild(chev);
  head.appendChild(roleBadge(role));
  if (idxLabel) head.appendChild(el("span", "req-idx", idxLabel));
  head.appendChild(el("span", "req-chars", t("web.request.chars", { count: text.length })));
  if (clipped) {
    const clip = el("span", "req-clip", t("web.request.clipped"));
    clip.title = t("web.request.clipped_tip");
    head.appendChild(clip);
  }
  if (!open) head.appendChild(el("span", "req-preview", previewOf(text)));
  return head;
}

export interface MessageCardArgs {
  idx: number;
  msg: Dict;
  spans: MaskSpan[];
  open: boolean;
  query: string;
  onActivate: MaskActivate;
  onToggle: () => void;
}

export function messageCard(args: MessageCardArgs): HTMLElement {
  const { idx, msg, spans, open, query, onActivate, onToggle } = args;
  const role = str(msg.role) || "user";
  const text = str(msg.text);
  const clipped = msg.clipped === true;
  const card = el("div", "req-msg" + (open ? "" : " collapsed"));
  card.dataset.idx = String(idx);
  card.dataset.role = role;
  const head = cardHead(role, "#" + (idx + 1), text, open, clipped);
  head.addEventListener("click", (ev) => {
    ev.preventDefault();
    onToggle();
  });
  card.appendChild(head);
  const body = el("div", "req-msg-body");
  body.hidden = !open;
  body.appendChild(maskedPre(text, spans, { query, onActivate }));
  if (clipped) body.appendChild(el("div", "req-clip-note", t("web.request.clipped_note")));
  card.appendChild(body);
  return card;
}

export interface SystemCardArgs {
  text: string;
  spans: MaskSpan[];
  open: boolean;
  clipped: boolean;
  query: string;
  onActivate: MaskActivate;
  onToggle: () => void;
}

export function systemCard(args: SystemCardArgs): HTMLElement {
  const { text, spans, open, clipped, query, onActivate, onToggle } = args;
  const card = el("div", "req-sys-card" + (open ? "" : " collapsed"));
  const head = cardHead("system", "", text, open, clipped);
  head.addEventListener("click", (ev) => {
    ev.preventDefault();
    onToggle();
  });
  card.appendChild(head);
  const body = el("div", "req-msg-body");
  body.hidden = !open;
  body.appendChild(maskedPre(text, spans, { query, onActivate }));
  if (clipped) body.appendChild(el("div", "req-clip-note", t("web.request.clipped_note")));
  card.appendChild(body);
  return card;
}
