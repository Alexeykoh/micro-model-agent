// Action trail for the activity rail: what tool is running now and what
// finished recently. State is per session, like the rail counters, so a
// background tab never leaks its tools into the active composer rail.
import type { Dict } from "./core/store/types.js";
import { t } from "./i18n.js";
import { argText, firstOutputLine, labelOf } from "./format.js";
import { formatDuration } from "./duration.js";

export interface RailAction {
  id: string;
  name: string;
  label: string;
  target: string;
  startedAt: number;
  durationMs?: number;
  success?: boolean;
  error?: string;
}

export interface RailActionView {
  cls: "ok" | "fail";
  glyph: string;
  text: string;
  title: string;
}

interface ActionState {
  /** Running tools, newest last (parallel calls can overlap). */
  active: RailAction[];
  /** Finished tools, newest first. */
  recent: RailAction[];
}

const RECENT_MAX = 4;
const states = new Map<string, ActionState>();

function entry(key: string): ActionState {
  let st = states.get(key);
  if (!st) {
    st = { active: [], recent: [] };
    states.set(key, st);
  }
  return st;
}

function callId(data: Dict): string {
  return typeof data.toolCallId === "string" ? data.toolCallId : "";
}

function nameOf(data: Dict): string {
  return typeof data.name === "string" ? data.name : "";
}

function stamp(data: Dict, fallback: number): number {
  return typeof data.ts === "number" && Number.isFinite(data.ts) ? data.ts : fallback;
}

function makeAction(data: Dict, startedAt: number): RailAction {
  const name = nameOf(data);
  return {
    id: callId(data),
    name,
    label: labelOf(name),
    target: argText(data.args),
    startedAt,
  };
}

/** A tool started: remember its target and start a per-call clock. */
export function actionStart(key: string, data: Dict, now = Date.now()): void {
  const st = entry(key);
  const action = makeAction(data, stamp(data, now));
  if (action.id) st.active = st.active.filter((a) => a.id !== action.id);
  st.active.push(action);
}

/** A tool finished: move it from running to the recent trail with its outcome. */
export function actionEnd(key: string, data: Dict, now = Date.now()): void {
  const st = entry(key);
  const id = callId(data);
  const name = nameOf(data);
  let idx = id ? st.active.findIndex((a) => a.id === id) : -1;
  if (idx < 0 && !id) {
    for (let i = st.active.length - 1; i >= 0; i--) {
      if (st.active[i].name === name) {
        idx = i;
        break;
      }
    }
  }
  const action = idx >= 0 ? st.active.splice(idx, 1)[0] : makeAction(data, 0);
  const endedAt = stamp(data, now);
  const success = data.success !== false;
  const reported =
    typeof data.durationMs === "number" && Number.isFinite(data.durationMs)
      ? data.durationMs
      : action.startedAt
        ? Math.max(0, endedAt - action.startedAt)
        : 0;
  action.durationMs = reported;
  action.success = success;
  if (!success) {
    const output = typeof data.output === "string" ? data.output : "";
    action.error = firstOutputLine(output);
  }
  st.recent.unshift(action);
  if (st.recent.length > RECENT_MAX) st.recent.length = RECENT_MAX;
}

/** The turn ended (or restarted): drop its action trail. */
export function resetActions(key: string): void {
  states.delete(key);
}

export function actionsFor(key: string): ActionState {
  return states.get(key) || { active: [], recent: [] };
}

/** One-line summary of the currently running tool with its live elapsed time. */
export function railNow(key: string, now = Date.now()): string {
  const st = states.get(key);
  if (!st || !st.active.length) return "";
  const action = st.active[st.active.length - 1];
  const base = action.target ? action.label + " · " + action.target : action.label;
  const more = st.active.length > 1 ? " " + t("web.rail.plus", { count: st.active.length - 1 }) : "";
  const elapsed = formatDuration(Math.max(0, now - action.startedAt));
  return "◇ " + t("web.rail.now", { action: base + more, time: elapsed });
}

/** Recent finished tools, newest first, ready for the rail's compact trail. */
export function railRecent(key: string): RailActionView[] {
  const st = states.get(key);
  if (!st) return [];
  return st.recent.map((action) => {
    const ok = action.success !== false;
    const glyph = ok ? "✓ " : "✗ ";
    const parts = [action.label];
    if (action.target) parts.push(action.target);
    if (typeof action.durationMs === "number") {
      const duration = formatDuration(action.durationMs);
      if (duration) parts.push(duration);
    }
    const titleParts = [...parts];
    if (!ok && action.error) {
      titleParts.push(action.error);
      const short = action.error.length > 70 ? action.error.slice(0, 67) + "…" : action.error;
      parts.push(short);
    }
    return { cls: ok ? "ok" : "fail", glyph, text: parts.join(" · "), title: titleParts.join(" · ") };
  });
}

/** Paint the current action and recent trail into the rail nodes. */
export function paintActions(
  nodes: {
    now: HTMLElement | null;
    sep: HTMLElement | null;
    recent: HTMLElement | null;
  },
  key: string,
  now = Date.now(),
): void {
  const nowText = railNow(key, now);
  if (nodes.now) {
    if (nodes.now.textContent !== nowText) nodes.now.textContent = nowText;
    nodes.now.hidden = !nowText;
  }
  if (nodes.sep) nodes.sep.hidden = !nowText;
  if (!nodes.recent) return;
  const items = railRecent(key);
  nodes.recent.hidden = items.length === 0;
  const sig = JSON.stringify(items.map((i) => [i.cls, i.text]));
  if (nodes.recent.dataset.sig === sig) return;
  nodes.recent.dataset.sig = sig;
  nodes.recent.replaceChildren();
  if (!items.length) {
    nodes.recent.removeAttribute("title");
    return;
  }
  const latest = items[0];
  const row = document.createElement("span");
  row.className = "ra " + latest.cls;
  row.title = latest.title;
  row.textContent = latest.glyph + latest.text;
  nodes.recent.appendChild(row);
  if (items.length > 1) {
    const more = document.createElement("span");
    more.className = "ra-more";
    more.title = items.map((i) => i.glyph + i.text).join("\n");
    more.textContent = t("web.rail.plus", { count: items.length - 1 });
    nodes.recent.appendChild(more);
  }
}
