// Body of the "Provider request" popup: role badges, expand/collapse, role
// filters, search with highlight and optional request details. Mask rendering
// and symmetric DLP jump are delegated to `request-render.ts` / `dlp-mask.ts`.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";
import { maskedText, matchCount, roleBadge, type MaskActivate } from "./request-render.js";
import { copyRow, metaNode, str } from "./request-meta.js";
import { messageCard, systemCard } from "./request-cards.js";
import type { RequestMasks } from "../feed/dlp-mask.js";

export interface RequestViewFocus {
  messageIdx?: number;
  hitKey?: string;
}

export interface RequestViewOptions {
  onActivate: MaskActivate;
  focus?: RequestViewFocus;
  /** Открыть окно «Политика данных (DLP)» для сводки хода. */
  onOpenDlp?: () => void;
}

const SHORT_MSG = 600;
const SYSTEM_OPEN_LIMIT = 1200;
const ROLES = ["all", "user", "assistant", "tool", "system"] as const;

/** Собрать тело поп-апа из снимка запроса. */
export function buildRequestBody(
  request: Dict,
  masks: RequestMasks,
  opts: RequestViewOptions,
): HTMLElement {
  const rawMessages = Array.isArray(request.messages) ? request.messages : [];
  const rawTools = Array.isArray(request.tools) ? request.tools : [];
  const system = str(request.system);
  let roleFilter: string = "all";
  let query = "";
  const expanded = new Map<number, boolean>();
  let sysExpanded: boolean | null = null;
  let toolsOpen: boolean | null = null;

  const focusKey = opts.focus?.hitKey;
  if (focusKey) {
    masks.messages.forEach((spans, idx) => {
      if (spans.some((s) => s.key === focusKey)) expanded.set(idx, true);
    });
    if (masks.system.some((s) => s.key === focusKey)) sysExpanded = true;
    if (Object.values(masks.tools).some((spans) => spans.some((s) => s.key === focusKey))) {
      toolsOpen = true;
    }
  }

  const wrap = el("div", "req-view");
  wrap.appendChild(metaNode(request));
  if (request.truncated === true) {
    wrap.appendChild(el("div", "req-truncated", t("web.request.truncated")));
  }

  // ── тулбар: поиск, фильтры ролей, развернуть/свернуть ───────────────────
  const toolbar = el("div", "req-toolbar");
  const searchWrap = el("div", "req-search-wrap");
  const input = document.createElement("input");
  input.type = "search";
  input.className = "req-search";
  input.placeholder = t("web.request.search_ph");
  input.setAttribute("aria-label", t("web.request.search_ph"));
  const clear = el("button", "linkbtn req-search-clear", "✕");
  clear.type = "button";
  clear.title = t("web.request.search_clear");
  clear.hidden = true;
  const setQuery = (value: string): void => {
    query = value;
    input.value = value;
    clear.hidden = !value;
    renderResults();
  };
  input.addEventListener("input", () => setQuery(input.value));
  input.addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).key === "Escape" && input.value) {
      ev.preventDefault();
      setQuery("");
    }
  });
  clear.addEventListener("click", () => setQuery(""));
  searchWrap.appendChild(input);
  searchWrap.appendChild(clear);
  toolbar.appendChild(searchWrap);
  const chips = el("div", "req-role-filters");
  toolbar.appendChild(chips);
  const countEl = el("span", "req-search-count");
  toolbar.appendChild(countEl);
  const expandBtn = el("button", "linkbtn req-expand-all");
  expandBtn.type = "button";
  expandBtn.hidden = true;
  toolbar.appendChild(expandBtn);
  wrap.appendChild(toolbar);

  const sysSlot = el("div", "req-sys-slot");
  wrap.appendChild(sysSlot);
  const msgSection = el("div", "req-section", t("web.request.messages"));
  wrap.appendChild(msgSection);
  const msgList = el("div", "req-messages");
  wrap.appendChild(msgList);
  const emptyEl = el("div", "detail req-empty");
  emptyEl.hidden = true;
  wrap.appendChild(emptyEl);
  const toolsSlot = el("div", "req-tools-slot");
  wrap.appendChild(toolsSlot);
  const actions = copyRow(request);
  if (opts.onOpenDlp) {
    const dlpBtn = el("button", "linkbtn req-dlp-open", t("web.dlp.title"));
    dlpBtn.type = "button";
    dlpBtn.addEventListener("click", opts.onOpenDlp);
    actions.insertBefore(dlpBtn, actions.firstChild);
  }
  wrap.appendChild(actions);

  const validMessages: Array<{ idx: number; msg: Dict }> = [];
  rawMessages.forEach((raw, idx) => {
    if (raw && typeof raw === "object") validMessages.push({ idx, msg: raw as Dict });
  });

  function effectiveExpanded(idx: number, text: string): boolean {
    const forced = expanded.get(idx);
    if (forced !== undefined) return forced;
    if (query.trim()) return true;
    return text.length <= SHORT_MSG;
  }

  function renderChips(): void {
    const counts: Record<string, number> = { all: validMessages.length, system: system ? 1 : 0 };
    for (const { msg } of validMessages) {
      const role = str(msg.role) || "user";
      counts[role] = (counts[role] ?? 0) + 1;
    }
    chips.textContent = "";
    for (const role of ROLES) {
      if (role !== "all" && !counts[role]) continue;
      const btn = el("button", "req-chip-btn" + (roleFilter === role ? " on" : ""));
      btn.type = "button";
      btn.setAttribute("data-role", role);
      btn.setAttribute("aria-pressed", String(roleFilter === role));
      if (role === "all") btn.appendChild(el("span", "", t("web.request.filter_all")));
      else btn.appendChild(roleBadge(role));
      btn.appendChild(el("span", "req-chip-count", String(counts[role] ?? 0)));
      btn.addEventListener("click", () => {
        roleFilter = role;
        renderResults();
      });
      chips.appendChild(btn);
    }
  }

  function effectiveSysOpen(): boolean {
    if (sysExpanded !== null) return sysExpanded;
    if (query.trim()) return true;
    return system.length <= SYSTEM_OPEN_LIMIT && request.systemClipped !== true;
  }

  function renderResults(): void {
    renderChips();
    const q = query.trim();
    const qLower = q.toLowerCase();
    sysSlot.textContent = "";
    msgList.textContent = "";
    toolsSlot.textContent = "";
    emptyEl.hidden = true;
    countEl.textContent = "";
    let matches = 0;
    let anyShown = false;

    const showSystem = (roleFilter === "all" || roleFilter === "system") && !!system;
    const systemMatches = showSystem && (!qLower || system.toLowerCase().includes(qLower));
    if (systemMatches && system) {
      sysSlot.appendChild(
        systemCard({
          text: system,
          spans: masks.system,
          open: effectiveSysOpen(),
          clipped: request.systemClipped === true,
          query,
          onActivate: opts.onActivate,
          onToggle: () => {
            sysExpanded = !effectiveSysOpen();
            renderResults();
          },
        }),
      );
      anyShown = true;
      if (qLower) matches += matchCount(system, q);
    }

    const showMessages = roleFilter !== "system";
    msgSection.hidden = !showMessages;
    const visible: Array<{ idx: number; msg: Dict }> = [];
    if (showMessages) {
      for (const entry of validMessages) {
        const text = str(entry.msg.text);
        const role = str(entry.msg.role) || "user";
        if (roleFilter !== "all" && role !== roleFilter) continue;
        if (qLower && !text.toLowerCase().includes(qLower)) continue;
        visible.push(entry);
        const open = effectiveExpanded(entry.idx, text);
        msgList.appendChild(
          messageCard({
            idx: entry.idx,
            msg: entry.msg,
            spans: masks.messages[entry.idx] ?? [],
            open,
            query,
            onActivate: opts.onActivate,
            onToggle: () => {
              expanded.set(entry.idx, !effectiveExpanded(entry.idx, text));
              renderResults();
            },
          }),
        );
        anyShown = true;
        if (qLower) matches += matchCount(text, q);
      }
      if (!validMessages.length && roleFilter === "all" && !qLower) {
        msgList.appendChild(el("div", "detail", t("web.request.no_messages")));
      }
    }

    if (roleFilter === "all") {
      const shownTools = rawTools.filter((raw): raw is Dict => {
        if (!raw || typeof raw !== "object") return false;
        if (!qLower) return true;
        const tool = raw as Dict;
        return str(tool.description).toLowerCase().includes(qLower) || str(tool.name).toLowerCase().includes(qLower);
      });
      if (shownTools.length) {
        const details = document.createElement("details");
        details.className = "req-tools";
        details.open = toolsOpen !== null ? toolsOpen : !!qLower;
        details.addEventListener("toggle", () => {
          toolsOpen = details.open;
        });
        const summary = document.createElement("summary");
        summary.textContent = t("web.request.tools", { count: shownTools.length });
        details.appendChild(summary);
        for (const tool of shownTools) {
          const item = el("div", "req-tool");
          item.appendChild(el("b", "req-tool-name", str(tool.name)));
          const desc = str(tool.description);
          if (desc) {
            const descNode = el("div", "req-tool-desc");
            descNode.appendChild(
              maskedText(desc, masks.tools[str(tool.name)] ?? [], { query, onActivate: opts.onActivate }),
            );
            item.appendChild(descNode);
            if (qLower) matches += matchCount(desc, q);
          }
          details.appendChild(item);
          anyShown = true;
        }
        toolsSlot.appendChild(details);
      }
    }

    // Развернуть/свернуть все видимые сообщения.
    const canExpand = showMessages && visible.length > 0;
    expandBtn.hidden = !canExpand;
    if (canExpand) {
      const allOpen = visible.every((e) => effectiveExpanded(e.idx, str(e.msg.text)));
      expandBtn.textContent = allOpen ? t("web.request.collapse_all") : t("web.request.expand_all");
      expandBtn.onclick = () => {
        for (const e of visible) expanded.set(e.idx, !allOpen);
        renderResults();
      };
    }

    if (q) {
      countEl.textContent = t("web.request.search_count", { count: matches });
      if (!anyShown) {
        emptyEl.textContent = t("web.request.search_empty", { query: q });
        emptyEl.hidden = false;
      }
    } else if (!anyShown && roleFilter !== "all") {
      emptyEl.textContent = t("web.request.filter_empty", { role: roleFilter });
      emptyEl.hidden = false;
    }
  }

  renderResults();
  return wrap;
}
