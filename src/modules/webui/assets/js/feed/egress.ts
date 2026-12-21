// DLP badge + details popup for one agent turn. The summary is aggregate-only:
// classes, PII kinds and destination, never original values or token ids.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { openSubDialog } from "../subdialog.js";
import type { Dict } from "../core/store/types.js";
import {
  attachMaskCard,
  hitKey,
  hitWhere,
  hitsOf,
  kindLabel,
  secretKindLabel,
  type MaskHit,
} from "./dlp-mask.js";

const CLASSES = ["path", "machine", "env", "secret", "pii", "file-content"] as const;

/** Последняя сводка DLP хода — для поп-апа «Запрос провайдеру» (маски/hover). */
let lastEgress: Dict | null = null;

/** Сводка последнего хода (live или из истории); null — ещё не было. */
export function lastEgressSummary(): Dict | null {
  return lastEgress;
}

function num(value: unknown): number {
  return typeof value === "number" && isFinite(value) ? value : 0;
}

function kindsOf(summary: Dict, dataClass: string): string[] {
  const kinds = summary.kinds;
  if (!kinds || typeof kinds !== "object") return [];
  const list = (kinds as Dict)[dataClass];
  return Array.isArray(list) ? list.map((k) => kindLabel(dataClass, String(k))) : [];
}

function statsOf(summary: Dict, dataClass: string): number {
  const stats = summary.stats;
  if (!stats || typeof stats !== "object") return 0;
  return num((stats as Dict)[dataClass]);
}

function targetsOf(summary: Dict): Array<{ trusted: boolean; host?: string }> {
  if (!Array.isArray(summary.targets)) return [];
  return summary.targets
    .filter((x): x is Dict => !!x && typeof x === "object")
    .map((x) => ({ trusted: x.trusted === true, host: typeof x.host === "string" ? x.host : undefined }));
}

interface SecretKind {
  kind: string;
  count: number;
  previews: string[];
}

/** Детализация секретов из агрегата; старые записи истории её не имеют. */
function secretsOf(summary: Dict): SecretKind[] {
  if (!Array.isArray(summary.secrets)) return [];
  return summary.secrets
    .filter((x): x is Dict => !!x && typeof x === "object")
    .map((x) => ({
      kind: String(x.kind ?? ""),
      count: num(x.count),
      previews: Array.isArray(x.previews)
        ? x.previews.filter((p): p is string => typeof p === "string")
        : [],
    }))
    .filter((x) => x.kind && x.count > 0);
}

function secretRow(secret: SecretKind): HTMLElement {
  const row = el("div", "dlp-row dlp-secret");
  row.appendChild(el("span", "dlp-class", secretKindLabel(secret.kind)));
  if (secret.previews.length) {
    row.appendChild(el("span", "dlp-preview", secret.previews.join(", ")));
  }
  row.appendChild(el("b", "dlp-count", String(secret.count)));
  return row;
}

function hitRow(hit: MaskHit, summary: Dict, focused: boolean): HTMLElement {
  const row = el("button", "dlp-hit" + (focused ? " dlp-hit-focus" : ""));
  row.type = "button";
  row.setAttribute("data-hit-key", hitKey(hit));
  row.appendChild(el("span", "dlp-hit-where", hitWhere(hit)));
  row.appendChild(el("span", "dlp-hit-sep", "·"));
  const span = hit.field ? `${hit.field}[${hit.start}–${hit.end}]` : String(hit.start);
  row.appendChild(el("span", "dlp-hit-span", span));
  row.appendChild(el("span", "dlp-hit-arrow", "→"));
  row.appendChild(el("span", "dlp-hit-repl", hit.replacement));
  attachMaskCard(row, hit);
  // Переход к тексту запроса: лента не знает индексов сообщений запроса,
  // поэтому открываем снимок исходящего запроса (U20) на нужной находке.
  row.addEventListener("click", (ev) => {
    ev.preventDefault();
    const view = document.defaultView as (Window & { CustomEvent?: typeof CustomEvent }) | null;
    const EventCtor = view?.CustomEvent ?? CustomEvent;
    document.dispatchEvent(
      new EventCtor("mma:open-request", {
        detail: {
          messageIdx: hit.messageIdx,
          tool: hit.tool,
          hitKey: hitKey(hit),
          egress: summary,
        },
      }),
    );
  });
  return row;
}

function detailsNode(summary: Dict, focusKey?: string): HTMLElement {
  const wrap = el("div", "dlp-details");
  const total = num(summary.total);
  wrap.appendChild(el("div", "dlp-total", t("web.dlp.total", { count: total })));
  if (total === 0) wrap.appendChild(el("div", "detail", t("web.dlp.empty")));

  const secrets = secretsOf(summary);
  const hits = hitsOf(summary);
  for (const dataClass of CLASSES) {
    const count = statsOf(summary, dataClass);
    if (count <= 0) continue;
    const classHits = hits.filter((h) => h.dataClass === dataClass);
    // Каждый класс — свёрнутый блок: pop-up открывается обзором счётчиков,
    // а список позиций (десятки строк) раскрывается только по запросу.
    const sec = document.createElement("details");
    sec.className = "dlp-sec";
    const focusedHere = !!focusKey && classHits.some((h) => hitKey(h) === focusKey);
    if (focusedHere) sec.open = true;
    const head = document.createElement("summary");
    head.className = "dlp-row dlp-summary";
    head.appendChild(el("span", "dlp-class", t("web.dlp.class." + dataClass)));
    const kinds = kindsOf(summary, dataClass);
    // Секреты не имеют полезного публичного вида — раскрываем их ниже по типам.
    if (kinds.length && dataClass !== "secret") {
      head.appendChild(el("span", "dlp-kinds", t("web.dlp.kinds", { list: kinds.join(", ") })));
    }
    head.appendChild(el("b", "dlp-count", String(count)));
    sec.appendChild(head);
    if (dataClass === "secret") {
      for (const secret of secrets) sec.appendChild(secretRow(secret));
    }
    if (classHits.length) {
      const list = el("div", "dlp-hits");
      list.appendChild(el("div", "dlp-hits-title", t("web.dlp.hits_title")));
      for (const hit of classHits) {
        list.appendChild(hitRow(hit, summary, hitKey(hit) === focusKey));
      }
      sec.appendChild(list);
    }
    wrap.appendChild(sec);
  }

  const truncated = num(summary.hitsTruncated);
  if (truncated > 0) wrap.appendChild(el("div", "dlp-truncated", t("web.dlp.hits_truncated", { count: truncated })));

  const targets = targetsOf(summary);
  if (targets.length) {
    const row = el("div", "dlp-row dlp-target");
    row.appendChild(el("span", "dlp-class", t("web.dlp.destination")));
    for (const target of targets) {
      const label = target.trusted ? t("web.dlp.local") : t("web.dlp.external");
      row.appendChild(el("span", "dlp-host", target.host ? `${label}: ${target.host}` : label));
    }
    wrap.appendChild(row);
  }
  return wrap;
}

/** Открыть окно DLP; `focusKey` раскрывает секцию и подсвечивает находку. */
export function openDlpDialog(summary: unknown, focusKey?: string): void {
  if (!summary || typeof summary !== "object") return;
  const data = summary as Dict;
  lastEgress = data;
  const body = detailsNode(data, focusKey);
  openSubDialog(t("web.dlp.title"), body);
  if (!focusKey) return;
  const rows = body.querySelectorAll<HTMLElement>(".dlp-hit");
  for (const row of rows) {
    if (row.getAttribute("data-hit-key") !== focusKey) continue;
    scrollHitIntoView(row);
    break;
  }
}

function scrollHitIntoView(node: HTMLElement): void {
  try {
    node.scrollIntoView({ block: "nearest" });
  } catch {
    /* тестовый DOM без layout — подсветки достаточно */
  }
}

/** Маленькая жёлтая иконка щита: без эмодзи, наследует цвет от `.dlp-badge`. */
function shieldIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "dlp-shield");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M8 1.5 13 3.1v4.1c0 3.2-2 5.7-5 7.3-3-1.6-5-4.1-5-7.3V3.1L8 1.5Z");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

/** Badge for a turn footer; `total: 0` still renders (policy is on). */
export function egressBadge(summary: unknown): HTMLElement | null {
  if (!summary || typeof summary !== "object") return null;
  const data = summary as Dict;
  lastEgress = data;
  const total = num(data.total);
  const badge = el("button", "dlp-badge" + (total === 0 ? " clean" : ""));
  badge.type = "button";
  const title = t("web.dlp.badgeTitle", { count: total });
  badge.title = title;
  badge.setAttribute("aria-label", title);
  badge.appendChild(shieldIcon());
  badge.appendChild(el("span", "dlp-label", t("web.dlp.badge")));
  badge.addEventListener("click", (ev) => {
    ev.preventDefault();
    openDlpDialog(data);
  });
  return badge;
}
