// DLP mask DOM presentation: highlighted spans in the request snapshot plus a
// floating hover card. Metadata/mapping live in `dlp-data.ts`.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import {
  classLabel,
  hitWhere,
  kindLabel,
  normalizeMaskText,
  type MaskHit,
  type MaskSpan,
} from "./dlp-data.js";

export * from "./dlp-data.js";

let activeCard: HTMLElement | null = null;

/** Скрыть карточку (idempotent; вызывается и тестами). */
export function hideMaskCard(): void {
  if (activeCard?.parentNode) activeCard.parentNode.removeChild(activeCard);
  activeCard = null;
}

function snippetNode(text: string, span: MaskSpan): HTMLElement {
  const radius = 36;
  const from = Math.max(0, span.start - radius);
  const to = Math.min(text.length, span.end + radius);
  const node = el("div", "dlp-card-snippet");
  node.appendChild(document.createTextNode((from > 0 ? "…" : "") + text.slice(from, span.start)));
  node.appendChild(el("mark", "dlp-card-mark", text.slice(span.start, span.end)));
  node.appendChild(document.createTextNode(text.slice(span.end, to) + (to < text.length ? "…" : "")));
  return node;
}

function cardNode(hit: MaskHit, text?: string, span?: MaskSpan): HTMLElement {
  const card = el("div", "dlp-card");
  card.setAttribute("role", "tooltip");
  const head = el("div", "dlp-card-head");
  const cls = classLabel(hit.dataClass);
  head.appendChild(el("span", "dlp-card-class", cls));
  const kind = kindLabel(hit.dataClass, hit.kind);
  if (kind && kind !== cls) head.appendChild(el("span", "dlp-card-kind", " · " + kind));
  card.appendChild(head);
  card.appendChild(el("div", "dlp-card-place", hitWhere(hit)));
  const repl = el("div", "dlp-card-repl");
  repl.appendChild(el("span", "dlp-card-arrow", "→ "));
  const visible = normalizeMaskText(hit.outText || hit.replacement);
  repl.appendChild(el("code", "dlp-card-mask", visible));
  card.appendChild(repl);
  if (hit.preview) {
    card.appendChild(el("div", "dlp-card-preview", t("web.dlp.card_preview", { preview: hit.preview })));
  }
  if (text && span) card.appendChild(snippetNode(text, span));
  const range = `${hit.field ? hit.field : ""}[${hit.start}–${hit.end}]`;
  card.appendChild(el("div", "dlp-card-range", range));
  return card;
}

function positionCard(card: HTMLElement, target: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  const width = 420;
  const viewW = typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 1024;
  const viewH = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : 768;
  const left = Math.max(8, Math.min(rect.left, viewW - width - 8));
  let top = rect.bottom + 6;
  const height = card.offsetHeight || 0;
  if (top + height > viewH - 8) top = Math.max(8, rect.top - height - 6);
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

export function showMaskCard(target: HTMLElement, hit: MaskHit, text?: string, span?: MaskSpan): void {
  hideMaskCard();
  const card = cardNode(hit, text, span);
  document.body.appendChild(card);
  positionCard(card, target);
  activeCard = card;
}

/** Повесить hover/focus-карточку на элемент, представляющий находку. */
export function attachMaskCard(target: HTMLElement, hit: MaskHit): void {
  const show = (): void => showMaskCard(target, hit);
  target.addEventListener("mouseenter", show);
  target.addEventListener("focus", show);
  target.addEventListener("mouseleave", hideMaskCard);
  target.addEventListener("blur", hideMaskCard);
}

export interface MaskRenderOptions {
  /** Клик/Enter по маске. Без колбэка маска остаётся только подсвеченной. */
  onActivate?: (hit: MaskHit, span: MaskSpan) => void;
}

/** Собрать текст с подсвеченными масками. */
export function renderMaskedText(
  text: string,
  spans: MaskSpan[],
  opts?: MaskRenderOptions,
): DocumentFragment {
  const frag = document.createDocumentFragment();
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor || span.end <= span.start || span.end > text.length) continue;
    if (span.start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, span.start)));
    const mask = el("span", "dlp-mask", text.slice(span.start, span.end));
    mask.setAttribute("data-class", span.hit.dataClass);
    mask.setAttribute("data-hit-key", span.key);
    const visible = span.hit.outText ? normalizeMaskText(span.hit.outText) : span.text;
    mask.setAttribute("aria-label", `${classLabel(span.hit.dataClass)} → ${visible}`);
    const onActivate = opts?.onActivate;
    if (onActivate) {
      mask.setAttribute("role", "button");
      mask.setAttribute("tabindex", "0");
      const fire = (ev: Event): void => {
        ev.preventDefault();
        onActivate(span.hit, span);
      };
      mask.addEventListener("click", fire);
      mask.addEventListener("keydown", (ev) => {
        const key = (ev as KeyboardEvent).key;
        if (key === "Enter" || key === " ") fire(ev);
      });
    }
    mask.addEventListener("mouseenter", () => showMaskCard(mask, span.hit, text, span));
    mask.addEventListener("mouseleave", hideMaskCard);
    mask.addEventListener("focus", () => showMaskCard(mask, span.hit, text, span));
    mask.addEventListener("blur", hideMaskCard);
    frag.appendChild(mask);
    cursor = span.end;
  }
  if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
  return frag;
}
