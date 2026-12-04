// One-line summary of a collapsed agent-step group: localized counts with Lucide
// icons plus the run duration. Split out of `activity-group.ts` so the folding
// state machine stays under the 300-line rule; `activity-group.ts` re-exports
// `buildGroupSummary` for the stream cluster and DOM tests.
import { el, icon } from "../dom.js";
import { t, pluralCount } from "../i18n.js";
import { formatMs } from "../format.js";

export type Kind =
  | "failures"
  | "warnings"
  | "thoughts"
  | "reads"
  | "edits"
  | "commands"
  | "processes"
  | "tools";

const ORDER: Kind[] = [
  "failures",
  "warnings",
  "thoughts",
  "reads",
  "edits",
  "commands",
  "processes",
  "tools",
];
const KEYS: Record<Kind, string> = {
  failures: "web.group.failures",
  warnings: "web.group.warnings",
  thoughts: "web.group.thoughts",
  reads: "web.group.reads",
  edits: "web.group.edits",
  commands: "web.group.commands",
  processes: "web.group.processes",
  tools: "web.turn.tools", // existing plural set; no duplicate keys
};
// Lucide icons from the shared inlined set (MIT), one per category. All use the
// same dim color — the icon shape, not hue, carries the meaning.
const ICONS: Record<Kind, string> = {
  failures: "circle-alert",
  warnings: "triangle-alert",
  thoughts: "bulb",
  reads: "eye",
  edits: "file-text",
  commands: "code",
  processes: "terminal",
  tools: "wrench",
};

export function emptyCounts(): Record<Kind, number> {
  return {
    failures: 0,
    warnings: 0,
    thoughts: 0,
    reads: 0,
    edits: 0,
    commands: 0,
    processes: 0,
    tools: 0,
  };
}

/** Counts as icon + label parts, separated by the house `·` divider. */
export function buildParts(counts: Record<Kind, number>): HTMLElement {
  const parts = el("span", "parts");
  ORDER.filter((k) => counts[k] > 0).forEach((k, i) => {
    if (i) parts.appendChild(document.createTextNode(" · "));
    const part = el("span", `part part-${k}`);
    part.appendChild(icon(ICONS[k]));
    part.appendChild(document.createTextNode(pluralCount(KEYS[k], counts[k])));
    parts.appendChild(part);
  });
  return parts;
}

export function metaText(durMs: number): string {
  const dur = durMs > 0 ? formatMs(durMs) : "";
  return dur ? " · " + dur : "";
}

/** Build the one-line summary. Text parts shrink and ellipsize on narrow feeds. */
export function buildGroupSummary(counts: Record<Kind, number>, durMs: number): HTMLElement {
  const bar = el("button", "group-sum");
  bar.type = "button";
  bar.setAttribute("aria-expanded", "false");
  bar.setAttribute("aria-label", t("web.group.label"));

  bar.appendChild(buildParts(counts));
  bar.appendChild(el("span", "meta", metaText(durMs)));

  const tog = el("span", "tog");
  tog.appendChild(icon("chevron-right"));
  tog.setAttribute("title", t("web.action.show"));
  bar.appendChild(tog);
  return bar;
}
