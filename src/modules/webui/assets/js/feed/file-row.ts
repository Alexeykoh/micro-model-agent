// Чистый DOM-билдер строки файлового тула: без appendTo и без резолва ленты.
// Используется и основной лентой (tool-render.ts), и видом субагента
// (subagent-render.ts) —后者 не может звать cardFor(), который ищет #msgs.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { session, hooks } from "../store.js";
import type { Dict } from "../core/store/types.js";
import {
  FILE_TOOLS, OPENABLE_TOOLS,
  categoryOf, labelOf, hiddenText, isHiddenText, readRangeText, verbosity,
} from "../format.js";
import { copyText } from "../../md.js";

function displayPathFromRoot(path: unknown): string {
  const raw = String(path == null ? "" : path).replace(/\\/g, "/");
  try {
    const ws = session && session.host && session.host.workspace
      ? String(session.host.workspace).replace(/\\/g, "/").replace(/\/+$/, "")
      : "";
    if (ws && (raw === ws || raw.indexOf(ws + "/") === 0)) {
      const rel = raw === ws ? "" : raw.slice(ws.length + 1);
      if (rel) return rel;
    }
  } catch {
    /* fail-open: show raw path */
  }
  return raw;
}

/** Строка файлового тула; `null`, если тул не файловый или путь не задан. */
export function fileRow(name: string, args: Dict, ok?: boolean): HTMLElement | null {
  if (FILE_TOOLS.indexOf(name) === -1) return null;
  const path = args.path || args.file || args.dir;
  if (!path) return null;
  const rawPath = String(path);
  const hidden = isHiddenText(rawPath);
  const shown = hidden ? hiddenText(rawPath) : displayPathFromRoot(path);
  const row = el("div", "filerow " + categoryOf(name));
  row.appendChild(el("span", "g", "◇"));
  row.appendChild(el("span", "lab", labelOf(name)));
  row.appendChild(el("span", "sep", " · "));
  if (OPENABLE_TOOLS.indexOf(name) !== -1 && !hidden) {
    const openLink = el("a", "path", shown || rawPath);
    openLink.href = "/api/file?path=" + encodeURIComponent(rawPath);
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.title = t("web.card.open_title") + " · " + rawPath;
    openLink.addEventListener("click", (ev) => {
      const open = hooks.openFileInTree;
      if (!open) return;
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
        return;
      }
      ev.preventDefault();
      open(String(path));
    });
    row.appendChild(openLink);
  } else {
    const s = el("span", "tail" + (hidden ? " dlp-lock" : ""), hidden ? "" : shown || rawPath);
    if (hidden) s.appendChild(icon("lock"));
    s.title = hidden ? t("web.egress.hidden_tip") : rawPath;
    if (hidden) s.setAttribute("aria-label", t("web.egress.hidden_tip"));
    row.appendChild(s);
  }
  const range = readRangeText(name, args);
  if (range) {
    row.appendChild(el("span", "sep", " · "));
    const r = el("span", "tail range", range);
    r.title = t("web.tool.lines_title");
    row.appendChild(r);
  }
  const copyBtn = el("button", "copy-btn");
  copyBtn.type = "button";
  copyBtn.title = t("web.card.copy_title");
  copyBtn.setAttribute("aria-label", t("web.card.copy_title"));
  copyBtn.appendChild(icon("copy"));
  copyBtn.addEventListener("click", () => {
    copyText(rawPath).then((okCopy: boolean) => {
      copyBtn.replaceChildren(icon(okCopy ? "check" : "copy"));
      if (!okCopy) { const st = row.querySelector(".st"); if (st) st.textContent = " ⚠"; }
      window.setTimeout(() => copyBtn.replaceChildren(icon("copy")), 1400);
    });
  });
  row.appendChild(copyBtn);
  row.appendChild(el("span", "st", ok === false ? " ✗" : ok === true ? " ✓" : ""));
  if (ok === false) row.dataset.fail = "1";
  if (/\.drawio(\.xml)?$/i.test(rawPath) && verbosity() === "verbose") {
    row.appendChild(el("span", "detail", "↳ " + t("web.card.drawio_hint")));
  }
  return row;
}

/** Проставляет итог файловой строки по `tool_end`. */
export function markFileRow(row: HTMLElement, ok: boolean, suffix = ""): void {
  const st = row.querySelector(".st");
  if (st) st.textContent = (ok ? " ✓" : " ✗") + suffix;
  if (!ok) row.dataset.fail = "1";
}
