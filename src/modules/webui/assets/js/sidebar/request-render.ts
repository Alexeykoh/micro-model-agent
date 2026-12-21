// Role badges, masked text with search highlight, and pure search helpers for
// the "Provider request" popup. Masks come from `feed/dlp-mask.ts`.
import { el, icon } from "../dom.js";
import { renderMaskedText, type MaskHit, type MaskSpan } from "../feed/dlp-mask.js";

export type MaskActivate = (hit: MaskHit) => void;

/** Иконка/цвет бейджа по роли сообщения (неизвестные — нейтральные). */
const ROLE_META: Record<string, { cls: string; icon: string }> = {
  user: { cls: "user", icon: "user" },
  assistant: { cls: "assistant", icon: "bot" },
  tool: { cls: "tool", icon: "wrench" },
  system: { cls: "system", icon: "settings" },
  developer: { cls: "meta", icon: "plug" },
  function: { cls: "meta", icon: "wrench" },
};

export function roleMeta(role: string): { cls: string; icon: string } {
  return ROLE_META[role] ?? { cls: "meta", icon: "info" };
}

/** Бейдж роли: иконка + название (`user`, `assistant`, `tool`…). */
export function roleBadge(role: string): HTMLElement {
  const meta = roleMeta(role);
  const badge = el("span", "req-role-badge role-" + meta.cls);
  badge.setAttribute("data-role", role);
  badge.appendChild(icon(meta.icon));
  badge.appendChild(el("span", "req-role-text", role));
  return badge;
}

/** Диапазоны совпадений запроса (регистронезависимо, без перекрытий). */
export function searchRanges(text: string, query: string): Array<[number, number]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hay = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  let at = 0;
  while (at <= hay.length - needle.length) {
    const i = hay.indexOf(needle, at);
    if (i < 0) break;
    ranges.push([i, i + needle.length]);
    at = i + needle.length;
  }
  return ranges;
}

export function matchCount(text: string, query: string): number {
  return searchRanges(text, query).length;
}

function appendMarked(parent: Node, text: string, from: number, to: number, query: string): void {
  const slice = text.slice(from, to);
  const ranges = searchRanges(slice, query);
  if (!ranges.length) {
    if (slice) parent.appendChild(document.createTextNode(slice));
    return;
  }
  let cursor = 0;
  for (const [a, b] of ranges) {
    if (a > cursor) parent.appendChild(document.createTextNode(slice.slice(cursor, a)));
    parent.appendChild(el("mark", "req-search-hit", slice.slice(a, b)));
    cursor = b;
  }
  if (cursor < slice.length) parent.appendChild(document.createTextNode(slice.slice(cursor)));
  return;
}

/**
 * Текст с DLP-масками и подсветкой поиска: вне масок совпадения оборачиваются
 * в `<mark>`, маска с совпадением получает `.dlp-mask-hit`.
 */
export function maskedText(
  text: string,
  spans: MaskSpan[],
  opts: { query?: string; onActivate?: MaskActivate } = {},
): DocumentFragment {
  const query = opts.query ?? "";
  const frag = document.createDocumentFragment();
  if (!spans.length) {
    appendMarked(frag, text, 0, text.length, query);
    return frag;
  }
  const masked = renderMaskedText(text, spans, {
    onActivate: opts.onActivate ? (hit) => opts.onActivate?.(hit) : undefined,
  });
  // renderMaskedText already returns a fragment; walk its children to mark
  // plain text between masks and flag masks containing a search match.
  let cursor = 0;
  for (const child of Array.from(masked.childNodes)) {
    if (child.nodeType === 3) {
      appendMarked(frag, child.textContent ?? "", 0, (child.textContent ?? "").length, query);
      cursor += (child.textContent ?? "").length;
      continue;
    }
    const mask = child as HTMLElement;
    const len = (mask.textContent ?? "").length;
    if (query.trim() && searchRanges(mask.textContent ?? "", query).length) {
      mask.classList.add("dlp-mask-hit");
    }
    frag.appendChild(mask);
    cursor += len;
  }
  if (cursor < text.length) appendMarked(frag, text, cursor, text.length, query);
  return frag;
}

/** Текст сообщения с маской и поиском внутри `<pre class="req-text">`. */
export function maskedPre(
  text: string,
  spans: MaskSpan[],
  opts: { query?: string; onActivate?: MaskActivate } = {},
): HTMLElement {
  const pre = el("pre", "req-text");
  pre.appendChild(maskedText(text, spans, opts));
  return pre;
}
