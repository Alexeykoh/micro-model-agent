// Rendering of tool result cards: file rows, link lines and image cards —
// вынесено из `feed/turn.ts` (правило ≤300). Тело тула рисует ОДИН канал —
// `meta(kind:"tool")` в `feed/stream.ts` (паритет с терминальным
// `BodyStream.write`); `tool_end` только закрывает строку действия статусом.
import { el } from "../dom.js";
import { streamStateFor } from "../store.js";
import type { Dict } from "../core/store/types.js";
import {
  FILE_TOOLS, LINK_TOOLS, formatMs, verbosity, firstOutputLine,
} from "../format.js";
import { fileRow } from "./file-row.js";
import { imageCard } from "./image-card.js";
import { appendProcessCards } from "./process-card.js";
import { feedForEventStrict, appendTo, insertAfter } from "./core.js";

function safeUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url, location.href);
    if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "file:") {
      return u.href;
    }
  } catch {
    return null;
  }
  return null;
}

// File rows are always expanded: one `filerow` per file-tool call, no
// collapsing group.
function cardFor(name: string, args: Dict, sid: string | undefined, ok: boolean): HTMLElement | null {
  const feed = feedForEventStrict(sid);
  if (!feed) return null;
  if (FILE_TOOLS.indexOf(name) !== -1) {
    const row = fileRow(name, args, ok);
    if (!row) return null;
    appendTo(feed, row);
    return row;
  }
  if (LINK_TOOLS.indexOf(name) !== -1 && args.url) {
    const line = el("div", "linkline");
    line.appendChild(document.createTextNode("↳ "));
    const safe = safeUrl(args.url);
    if (safe) {
      const a = el("a", "", args.url);
      a.href = safe;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      line.appendChild(a);
      try {
        const host = new URL(safe).hostname;
        if (host) line.appendChild(el("span", "dom", " · " + host));
      } catch {
        /* no hostname */
      }
    } else {
      line.appendChild(el("span", "", args.url));
    }
    appendTo(feed, line);
    return line;
  }
  // Картинки тулов (browser/attach_image) рисуются в `onToolEnd` по данным
  // `tool_end.images` — здесь, на старте, никаких заглушек-обещаний.
  return null;
}

// Реальные картинки тулов приходят в `tool_end.images` (URL дискового файла
// либо inline data URL). Рисуем миниатюры после тела тула.
export function appendImageCards(data: Dict): void {
  if (!data.success || !Array.isArray(data.images) || !data.images.length) return;
  const feed = feedForEventStrict(data.sessionId);
  if (!feed) return;
  for (const url of data.images) {
    const card = imageCard(String(data.name || ""), String(url));
    if (card) appendTo(feed, card);
  }
}

export function finishToolEnd(data: Dict): void {
  const feed = feedForEventStrict(data.sessionId);
  const st = feed ? streamStateFor(feed) : null;
  const node = st ? st.toolNodes.get(data.toolCallId) : undefined;
  const line = node ? node.line : null;
  if (node && st) {
    node.line.classList.remove("running");
    const dur = formatMs(data.durationMs);
    node.status.textContent = data.success ? " ✓" + (dur ? " " + dur : "") : " ✗" + (dur ? " " + dur : "");
    if (!data.success) {
      node.status.classList.add("fail");
      st.runFails++;
    }
    st.toolNodes.delete(data.toolCallId);
  }
  const args = (st ? st.pendingArgs.get(data.toolCallId) : undefined) || {};
  if (st) st.pendingArgs.delete(data.toolCallId);
  // Фоновый bash: id процесса в выводе становится карточкой с живым выводом.
  // Рисуем до quiet-ветки, иначе в quiet карточка исчезла бы вместе с телом.
  if (data.name === "bash") appendProcessCards(feed, data.sessionId, data.output, args.command);
  // File tools render as a single filerow (viewer link + copy): the `.act`
  // line from `onToolStart` is replaced, otherwise the feed shows the same
  // action twice (act + filerow).
  const filePath = args.path || args.file || args.dir;
  if (FILE_TOOLS.indexOf(data.name) !== -1 && filePath) {
    if (line && line.parentNode) line.remove();
    if (verbosity() === "quiet") {
      if (data.success) {
        const card = cardFor(data.name, args, data.sessionId, data.success);
        if (card && st) st.runNodes.push(card);
        if (st) st.runDuration += typeof data.durationMs === "number" ? data.durationMs : 0;
      } else {
        const card = cardFor(data.name, args, data.sessionId, data.success);
        const cause = firstOutputLine(data.output);
        if (cause) insertAfter(card || line, el("div", "detail", "↳ " + cause));
        if (card && st) st.runNodes.push(card);
      }
      return;
    }
    // Тело уже нарисовано `meta(kind:"tool")` — здесь только карточка файла.
    cardFor(data.name, args, data.sessionId, data.success);
    return;
  }
  if (verbosity() === "quiet") {
    // Quiet hides tool bodies. Track successful nodes so a run of read-only
    // actions can fold at the next segment; a failure keeps its line and adds
    // a single `↳` cause instead of the whole model-facing body.
    if (data.success) {
      if (line && st) st.runNodes.push(line);
      const card = cardFor(data.name, args, data.sessionId, data.success);
      if (card && st) st.runNodes.push(card);
      if (st) st.runDuration += typeof data.durationMs === "number" ? data.durationMs : 0;
    } else {
      const cause = firstOutputLine(data.output);
      if (cause) insertAfter(line, el("div", "detail", "↳ " + cause));
    }
    return;
  }
  if (data.success) cardFor(data.name, args, data.sessionId, data.success);
}
