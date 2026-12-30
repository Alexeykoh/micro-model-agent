// Collapsible agent-step groups for the web feed. Steps are hidden the moment
// they appear: `appendTo` reports every new feed row via `hooks.afterFeedAppend`
// and this module moves it into the current group's hidden detail, refreshing
// the one-line summary in place. Clicking the summary reveals the real rows —
// no re-render, so timers, statuses and file cards survive.
import { el, setIcon } from "../dom.js";
import { t } from "../i18n.js";
import { hooks, streamStateFor, tabs as tabState } from "../store.js";
import { collapseSteps } from "../format.js";
import { activeFeed, scroll } from "./core.js";
import { buildGroupSummary, buildParts, emptyCounts, metaText } from "./group-summary.js";
import type { Kind } from "./group-summary.js";

export { buildGroupSummary } from "./group-summary.js";

// Subagent rows keep their live MMART slot outside a folded group. Retract and
// critic notices are user-facing blocks, not agent steps — both stay visible.
// `.metaln.status` is transient: `clearStatusLines()` removes it before the
// critic report arrives. Folding one leaves an empty summary group behind.
// Реплика модели между шагами (`.md.interim`) — не шаг: остаётся видимой в
// ленте и закрывает прогон. Сворачиваем только служебные строки шагов, иначе
// текст модели пропадает в раскрывающемся детале.
const ACTIVITY =
  ".think:not(.retract-block):not(.critic-block), .act:not(.jev), .procrow, .filerow, .linkline, " +
  ".cmdout, .metaln:not(.status):not(.notice), .errline, .warnline, .detail";
// Only real content splits a turn into separate groups. Failure/status rows
// belong to the same step run — otherwise every tool error starts a new
// summary instead of updating the current one. `.msg-actions` (copy buttons)
// is deliberately NOT a boundary: it is a chrome row of the answer above, and
// treating it as content split a run after an empty/zero-width answer.
const BOUNDARY =
  ".u, .md, .ans, .startbanner, .metric, " +
  ".act[data-tool-call-id], .act.jev, .retract-block, .critic-block, .q, .qcustom";
// Rows that are chrome/status, not content: a step run stays one summary
// across them even when a replay pass left two summaries around one.
const NEUTRAL = ".sysline, .msg-actions";
// Invisible formatting characters: `.trim()` keeps them, `textContent` looks
// non-empty while the row renders blank. Such a row must not split a run.
const HIDDEN_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]/g;

interface GroupState {
  summary: HTMLElement;
  detail: HTMLElement;
}
const groups = new WeakMap<HTMLElement, GroupState>();

function isActivity(node: HTMLElement): boolean {
  return node.matches(ACTIVITY) && !node.dataset.toolCallId;
}

/** Текст без скрытых форматирующих символов; пустой — не контент. */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN_CHARS, "").trim();
}

/** Видимый текст узла: скрытые форматирующие символы не считаются контентом. */
export function visibleText(node: Element): string {
  return stripHidden(node.textContent || "");
}

/** An empty (or only zero-width) Markdown row is invisible: no split. */
function isBlankText(node: Element): boolean {
  return node.matches(".md") && !visibleText(node);
}

/** Chrome/status rows that never separate two runs into different summaries. */
function isNeutral(node: Element): boolean {
  return node.matches(NEUTRAL) || isBlankText(node);
}

/** Neutral notes stay in the detail but are not counted as steps. */
function kindOf(node: HTMLElement): Kind | null {
  if (node.matches(".errline")) return "failures";
  if (node.matches(".warnline, .metaln.warn")) return "warnings";
  if (node.matches(".metaln, .detail, .msg-actions")) return null;
  if (node.classList.contains("think")) return "thoughts";
  if (node.classList.contains("procrow")) return "processes";
  if (
    node.classList.contains("cmdout") ||
    node.classList.contains("execute") ||
    node.classList.contains("exe")
  )
    return "commands";
  // `categoryOf()` yields `mutate`/`execute`; `.act` keeps legacy `mut`/`exe`.
  if (node.classList.contains("mutate") || node.classList.contains("mut")) return "edits";
  if (node.classList.contains("recon")) return "reads";
  return "tools";
}

function durationOf(node: HTMLElement): number {
  const ok = node.querySelector(".ok, .st, .dur");
  const m = /(\d+(?:\.\d+)?)\s*(ms|s)\b/.exec(ok ? ok.textContent || "" : "");
  if (!m) return 0;
  const value = Number(m[1]);
  return m[2] === "s" ? value * 1000 : value;
}

function refresh(feed: HTMLElement, g: GroupState): void {
  const counts = emptyCounts();
  let dur = 0;
  for (const node of Array.from(g.detail.children) as HTMLElement[]) {
    const kind = kindOf(node);
    if (kind) counts[kind]++;
    dur += durationOf(node);
  }
  // Fallback for rows without a rendered duration (e.g. interrupted tools).
  if (!dur) dur = streamStateFor(feed).runDuration;
  const parts = g.summary.querySelector(".parts") as HTMLElement | null;
  if (parts) {
    const before = parts.textContent;
    const next = buildParts(counts);
    parts.replaceChildren(...Array.from(next.childNodes));
    // Quiet pulse only when the counts actually changed (not on every frame).
    if (parts.textContent !== before) {
      parts.classList.remove("bump");
      void parts.offsetWidth; // restart the animation
      parts.classList.add("bump");
    }
  }
  const meta = g.summary.querySelector(".meta");
  if (meta) meta.textContent = metaText(dur);
}

function newGroup(feed: HTMLElement, node: HTMLElement): GroupState {
  const summary = buildGroupSummary(emptyCounts(), 0);
  summary.classList.add("enter");
  summary.addEventListener("click", () => toggleGroup(summary));
  const detail = el("div", "group-detail hidden");
  const parent = node.parentNode as ParentNode;
  parent.insertBefore(summary, node);
  parent.insertBefore(detail, node);
  const g = { summary, detail };
  groups.set(feed, g);
  return g;
}

function groupNode(feed: HTMLElement, node: HTMLElement): void {
  if (!feed || !collapseSteps() || !isActivity(node)) return;
  // Guard against a row reaching us twice: once it lives in a detail it must
  // stay there, otherwise `newGroup` would nest a group inside that detail.
  const host = node.parentElement?.closest(".group-detail") as HTMLElement | null;
  if (host) {
    const owner = host.previousElementSibling;
    if (owner?.classList.contains("group-sum"))
      refresh(feed, { summary: owner as HTMLElement, detail: host });
    return;
  }
  let g = groups.get(feed);
  if (g) {
    if (!g.summary.isConnected) g = undefined;
    else {
      // Walk back over status/error rows to this group's detail. A real content
      // block (user message, answer, copy row) ends the run instead.
      let prev = node.previousElementSibling;
      let sameRun = false;
      while (prev) {
        if (prev === g.detail) {
          sameRun = true;
          break;
        }
        if (prev.matches(BOUNDARY) && !isBlankText(prev)) break;
        prev = prev.previousElementSibling;
      }
      if (!sameRun) g = undefined;
    }
  }
  if (!g) g = newGroup(feed, node);
  g.detail.appendChild(node);
  refresh(feed, g);
  if (feed === activeFeed()) scroll();
}

/** Kept as the public name used by the stream cluster and DOM tests. */
export const trackNode = groupNode;

/** Lift groups that an earlier pass nested inside a detail back to the feed. */
function denest(feed: HTMLElement): void {
  const nested = Array.from(feed.querySelectorAll(".group-detail > .group-sum")) as HTMLElement[];
  for (const sum of nested) {
    const outer = sum.parentElement as HTMLElement;
    const detail = sum.nextElementSibling;
    if (outer.parentElement !== feed) continue;
    feed.insertBefore(sum, outer.nextSibling);
    if (detail?.classList.contains("group-detail")) feed.insertBefore(detail, sum.nextSibling);
  }
}

/** Restore real rows and drop summaries (e.g. when the option is turned off). */
function unfoldIn(feed: HTMLElement): void {
  for (const sum of Array.from(feed.querySelectorAll(".group-sum")) as HTMLElement[]) {
    const detail = sum.nextElementSibling;
    const parent = sum.parentNode;
    if (!parent) continue;
    if (detail?.classList.contains("group-detail")) {
      while (detail.firstChild) parent.insertBefore(detail.firstChild, sum);
      detail.remove();
    }
    sum.remove();
  }
  groups.delete(feed);
}

/** Re-apply the option to feeds that already have content. */
export function syncStepFolding(): void {
  // Only the active tab's feed is mounted in `#msgs`; background tabs keep
  // their feed detached. `querySelectorAll` alone missed them, so switching to
  // such a tab showed the opposite grouping until the option was toggled again.
  const feeds = new Set<HTMLElement>();
  for (const tab of tabState.tabs) if (tab?.feed) feeds.add(tab.feed as HTMLElement);
  for (const feed of Array.from(document.querySelectorAll(".feed")) as HTMLElement[])
    feeds.add(feed);
  for (const feed of feeds) {
    if (collapseSteps()) foldHistory(feed);
    else unfoldIn(feed);
  }
}

/** Close the current group on assistant text / turn end (summary stays). */
export function foldRun(feed?: HTMLElement | null): void {
  if (!feed || !collapseSteps()) return;
  groups.delete(feed);
  // Safety net for rows appended without going through `appendTo`.
  foldHistory(feed);
}

/**
 * Merge adjacent summaries separated only by neutral chrome rows. A replay or
 * sync pass can leave two summaries for one run when an invisible row (blank
 * Markdown, zero-width text, status line) sat between the steps — the user sees
 * the same run "breaking apart" into several cards. Real content (user/answer)
 * keeps the groups apart.
 */
function mergeRuns(feed: HTMLElement): void {
  for (const head of Array.from(feed.children) as HTMLElement[]) {
    if (!head.classList.contains("group-sum")) continue;
    const detail = head.nextElementSibling as HTMLElement | null;
    if (!detail || !detail.classList.contains("group-detail")) continue;
    // Absorb every following group reachable through neutral rows only.
    for (;;) {
      const skipped: Element[] = [];
      let next = detail.nextElementSibling;
      while (next && isNeutral(next)) {
        skipped.push(next);
        next = next.nextElementSibling;
      }
      if (!next || !next.classList.contains("group-sum")) break;
      const nextDetail = next.nextElementSibling as HTMLElement | null;
      if (!nextDetail || !nextDetail.classList.contains("group-detail")) break;
      while (nextDetail.firstChild) detail.appendChild(nextDetail.firstChild);
      nextDetail.remove();
      next.remove();
      // The skipped rows were chrome of the phantom answer (blank md + copy
      // bar). Leaving them would park a stale copy bar in front of the next
      // real answer, so consume them with the group they separated.
      for (const row of skipped) row.remove();
      refresh(feed, { summary: head, detail });
    }
  }
  groups.delete(feed);
}

/** Fold consecutive activity rows (history replay or a sync pass). */
export function foldHistory(feed: HTMLElement): void {
  groups.delete(feed);
  denest(feed);
  if (!collapseSteps()) return;
  for (const child of Array.from(feed.children) as HTMLElement[]) {
    if (child.classList.contains("group-sum") || child.classList.contains("group-detail"))
      continue;
    if (isActivity(child)) groupNode(feed, child);
    else if (child.matches(BOUNDARY) && !isBlankText(child)) groups.delete(feed);
  }
  mergeRuns(feed);
}

/** Expand/collapse one group in place, mirroring the `.think-h` toggle. */
function toggleGroup(head: HTMLElement): void {
  const detail = head.nextElementSibling;
  if (!detail || !detail.classList.contains("group-detail")) return;
  const hidden = detail.classList.toggle("hidden");
  head.setAttribute("aria-expanded", hidden ? "false" : "true");
  const tog = head.querySelector(".tog") as HTMLElement | null;
  if (tog) {
    setIcon(tog, hidden ? "chevron-right" : "chevron-down");
    tog.title = t(hidden ? "web.action.show" : "web.action.hide");
  }
  scroll();
}

hooks.afterFeedAppend = (feed, node) => {
  if (!collapseSteps()) return;
  if (isActivity(node)) groupNode(feed, node);
  else if (node.matches(BOUNDARY)) groups.delete(feed);
};
hooks.afterConfig = () => syncStepFolding();
