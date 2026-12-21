// Session history replay for the feed: `/api/sessions/:id/history` rendering.
// Extracted from `feed.js`; `feed.js` re-exports this module's public surface.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { categoryOf, labelOf, argText, jevArgText, formatMs, verbosity } from "../format.js";
import { renderMarkdown } from "../../md.js";
import { api } from "../api.js";
import { imageCard } from "./image-card.js";
import { egressBadge } from "./egress.js";
import type { Dict } from "../core/store/types.js";
import {
  feedHasContent,
  clearEmpty,
  scrollToBottom,
  activeFeed,
  liveFeed,
  mdOpts,
  buildThinkBlock,
  appendActionsRow,
  userBlock,
} from "./core.js";
import { buildRetractBlock } from "./retract-block.js";
import { foldHistory, stripHidden } from "./activity-group.js";
import { applyCardMeta, buildSubagentCard } from "./subagent-card.js";
import { mountUiBlock, mountUiBlocks, type UiBlock } from "./ui-block.js";
import { collapseAnswer } from "./answer-collapse.js";

function renderAssistantText(
  feed: HTMLElement,
  text: unknown,
  interim = false,
  blocks: Dict[] = [],
): void {
  const raw = String(text == null ? "" : text);
  // Emptiness is decided on VISIBLE text: a zero-width-only answer used to
  // render a blank `.md` plus a copy bar (phantom step-group boundary).
  const hasText = !!stripHidden(raw);
  if (!hasText && !blocks.length) return;
  const root = hasText ? renderMarkdown(feed, raw, mdOpts()) : null;
  // Как и в живой ленте: только последний ответ хода получает рейку/фон.
  if (root && interim) root.classList.add("interim");
  // Plugin blocks continue the final text (not a separate step row).
  const visible = blocks.map((entry) => entry.block).filter(Boolean) as UiBlock[];
  if (visible.length) {
    mountUiBlocks(feed, visible, root);
    // Как в живой ленте: текст, дублирующий виджет, свёрнут, но остаётся в DOM.
    if (root) collapseAnswer(root);
  }
  if (root) appendActionsRow(feed, root.innerText || root.textContent || "", raw);
}

function renderThinkBlock(feed: HTMLElement, text: unknown): void {
  const { wrap, body } = buildThinkBlock(false, false);
  body.textContent = text == null ? "" : String(text);
  feed.appendChild(wrap);
}

function renderHistoryAct(
  feed: HTMLElement,
  entry: Dict,
  statusNodes: Map<string, HTMLElement>,
): void {
  const jev = entry.name === "jev_decide";
  const args = jev ? jevArgText(entry.args) : argText(entry.args);
  if (entry.name === "subagent") {
    // История тоже показывает карточку и MMART; `seedSubagentRuns` свяжет
    // строку с прогоном по toolCallId и выставит фактическое состояние.
    const card = buildSubagentCard({ task: args, toolCallId: entry.toolCallId });
    if (entry.toolCallId) card.root.dataset.uiAnchor = String(entry.toolCallId);
    feed.appendChild(card.root);
    if (entry.toolCallId) statusNodes.set(entry.toolCallId, card.status);
    return;
  }
  const line = el("div", "act " + categoryOf(entry.name) + (jev ? " jev" : ""));
  if (entry.toolCallId) line.dataset.uiAnchor = String(entry.toolCallId);
  line.appendChild(el("span", "g", "◇"));
  if (jev) line.appendChild(el("span", "jev-badge", t("web.feed.jev_badge")));
  line.appendChild(el("span", "lab", labelOf(entry.name)));
  if (args) {
    line.appendChild(el("span", "sep", "·"));
    line.appendChild(el("span", "args", args));
  }
  const status = el("span", "ok", "");
  line.appendChild(status);
  feed.appendChild(line);
  if (entry.toolCallId) statusNodes.set(entry.toolCallId, status);
}

function renderHistoryResult(
  feed: HTMLElement,
  entry: Dict,
  statusNodes: Map<string, HTMLElement>,
): void {
  const dur = formatMs(entry.duration);
  const mark = (entry.success ? " ✓" : " ✗") + (dur ? " " + dur : "");
  const status = entry.toolCallId ? statusNodes.get(entry.toolCallId) : null;
  if (status) {
    status.textContent = mark;
    if (!entry.success) status.classList.add("fail");
    statusNodes.delete(entry.toolCallId);
  } else if (entry.tool === "subagent") {
    // Older logs keep only `tool_result` (no args): still show the card so the
    // delegation does not degrade into a bare "↳ Sub-agent task" line.
    const card = buildSubagentCard({ task: "", toolCallId: entry.toolCallId });
    applyCardMeta(card.root, {
      status: entry.success ? "done" : "failed",
      durationMs: entry.duration,
    });
    feed.appendChild(card.root);
  } else {
    const line = el("div", "act " + categoryOf(entry.tool));
    if (entry.toolCallId) line.dataset.uiAnchor = String(entry.toolCallId);
    line.appendChild(el("span", "g", "↳"));
    line.appendChild(el("span", "lab", labelOf(entry.tool)));
    line.appendChild(el("span", "ok" + (entry.success ? "" : " fail"), mark));
    feed.appendChild(line);
  }
  // Replay сохранённых картинок тула (файл уже может быть вытеснен ротацией —
  // imageCard сам рисует приглушённую пометку по `onerror`).
  if (entry.success && Array.isArray(entry.images) && entry.images.length) {
    for (const url of entry.images) {
      const card = imageCard(String(entry.tool || ""), String(url));
      if (card) feed.appendChild(card);
    }
  }
}

/**
 * Which final assistant owns a journaled block: the first final answer of the
 * same turn (block emitted during tool steps) or the last one before the block
 * (e.g. an action result). `null` means the block belongs to no turn.
 */
function finalForUiBlock(index: number, finals: number[], users: number[]): number | null {
  const nextUser = users.find((u) => u > index) ?? Infinity;
  const ahead = finals.find((f) => f >= index && f < nextUser);
  if (ahead !== undefined) return ahead;
  const behind = finals.filter((f) => f < index);
  const last = behind[behind.length - 1];
  if (last !== undefined && !users.some((u) => u > last && u < index)) return last;
  return null;
}

function renderHistory(feed: HTMLElement, entries: Dict[]): void {
  const statusNodes = new Map<string, HTMLElement>();
  // Последний assistant в ходе — финальный ответ (рейка/фон); всё, что было
  // до него в том же ходе, — промежуточные ответы и остаются без полосы слева.
  const finalAssistant = new Set<number>();
  let lastInTurn = -1;
  entries.forEach((entry, i) => {
    if (!entry || typeof entry.kind !== "string") return;
    if (entry.kind === "user") {
      if (lastInTurn >= 0) finalAssistant.add(lastInTurn);
      lastInTurn = -1;
    } else if (entry.kind === "assistant") {
      lastInTurn = i;
    }
  });
  if (lastInTurn >= 0) finalAssistant.add(lastInTurn);
  // Blocks are rendered with the final answer of their own turn, as in live.
  const finals = [...finalAssistant].sort((a, b) => a - b);
  const users = entries.flatMap((e, i) => (e?.kind === "user" ? [i] : []));
  const deferred = new Map<number, Dict[]>();
  const inlineBlocks = new Set<number>();
  entries.forEach((entry, i) => {
    if (entry?.kind !== "ui_block") return;
    const owner = finalForUiBlock(i, finals, users);
    if (owner === null) {
      inlineBlocks.add(i);
      return;
    }
    const list = deferred.get(owner) ?? [];
    list.push(entry);
    deferred.set(owner, list);
  });
  entries.forEach((entry, i) => {
    if (!entry || typeof entry.kind !== "string") return;
    switch (entry.kind) {
      case "user":
        feed.appendChild(userBlock(entry.text || "", entry.images));
        break;
      case "assistant":
        if (!finalAssistant.has(i) && verbosity() === "quiet") break;
        renderAssistantText(feed, entry.text || "", !finalAssistant.has(i), deferred.get(i));
        break;
      case "reasoning":
        // Empty/zero-width reasoning creates a "1 thought" summary with an
        // empty detail on replay — live never renders one (no chunks).
        if (stripHidden(String(entry.text || ""))) renderThinkBlock(feed, entry.text || "");
        break;
      case "retract":
        feed.appendChild(
          buildRetractBlock(entry.source, String(entry.text || ""), {
            verdict: entry.verdict,
            iteration: entry.iteration,
          }).wrap,
        );
        break;
      case "tool_call":
        renderHistoryAct(feed, entry, statusNodes);
        break;
      case "tool_result":
        renderHistoryResult(feed, entry, statusNodes);
        break;
      case "plan":
        // Plan step updates are internal gating diagnostics ("Step N check not
        // satisfied…"): live renders the plan card, not a transcript line, so a
        // replay must not sprinkle dim syslines between the step groups.
        break;
      case "context":
        if (entry.text) feed.appendChild(el("div", "detail", "↳ " + entry.text));
        break;
      case "error":
        feed.appendChild(el("div", "errline", "✗ " + (entry.text || "")));
        break;
      case "egress": {
        const badge = egressBadge(entry.egress);
        if (badge) feed.appendChild(badge);
        break;
      }
      case "ui_block":
        if (entry.block && inlineBlocks.has(i)) mountUiBlock(feed, entry.block);
        break;
      case "system":
        if (entry.text) feed.appendChild(el("div", "sysline", entry.text));
        break;
    }
  });
  // Replayed rows are all in the DOM now: fold consecutive step runs into the
  // same collapsible summary the live feed produces.
  foldHistory(feed);
}

/** Скелетон ленты: строки-заглушки, пока история не едет (INV-W8). */
function feedSkeleton(): HTMLElement {
  const wrap = el("div", "feed-skel");
  for (const width of ["88%", "62%", "74%", "46%"]) {
    const line = el("i");
    line.style.width = width;
    wrap.appendChild(line);
  }
  return wrap;
}

export async function loadHistory(tab: Dict): Promise<{ gone: boolean } | undefined> {
  if (!tab || tab.historyLoaded || tab.historyLoading) return { gone: !!tab.dead };
  tab.historyLoading = true;
  const placeholder = el("div", "detail", t("web.history.loading"));
  const skeleton = feedSkeleton();
  // Скелетон — только на пустой ленте: непустая уже показывает контент, а
  // `aria-busy` честно сообщает скринридеру, что данные ещё едут.
  if (!feedHasContent(tab.feed)) {
    clearEmpty(tab.feed);
    tab.feed.appendChild(placeholder);
    tab.feed.appendChild(skeleton);
  }
  tab.feed.setAttribute("aria-busy", "true");
  try {
    const r = await api<{ history?: Dict[] }>(
      "/api/sessions/" + encodeURIComponent(tab.id) + "/history",
    );
    // Скелетон и подсказка — не контент: снимаем их ДО проверки на дубль
    // (`feedHasContent` считает `.detail` содержимым и блокировал рендер).
    placeholder.remove();
    skeleton.remove();
    tab.historyLoaded = true;
    tab.historyFailed = false;
    if (!r.ok || !r.data || !Array.isArray(r.data.history)) {
      // 404 — сессии нет на сервере (удалена/подчищена): таб мёртв, ретраи
      // бесполезны, их размечает вызывающий (markTabDead). Остальное —
      // транзиент: одна строка и повтор при следующем открытии.
      if (r.status === 404) return { gone: true };
      tab.historyFailed = true;
      if (!feedHasContent(tab.feed))
        tab.feed.appendChild(el("div", "detail", t("web.history.unavailable")));
      return { gone: false };
    }
    // A live session already rendered its content over SSE: don't duplicate it.
    if (feedHasContent(tab.feed)) return;
    renderHistory(tab.feed, r.data.history);
    if (!r.data.history.length) tab.feed.appendChild(el("div", "detail", t("web.history.empty")));
    if (tab.feed === activeFeed()) scrollToBottom();
    else if (tab.feed === liveFeed()) scrollToBottom();
  } finally {
    // Ошибка чтения не должна оставить `historyLoading` и скелетон навсегда.
    tab.historyLoading = false;
    placeholder.remove();
    skeleton.remove();
    tab.feed.removeAttribute("aria-busy");
  }
}
