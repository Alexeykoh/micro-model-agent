// Кнопка-щит в композере: предпросмотр DLP-фильтрации промпта до отправки.
// Источник истины — серверный `POST /api/dlp/preview`; здесь только показ
// находок, итогового текста и политики по классам (без оригиналов в ответе).
import { api } from "../api.js";
import { el, icon, inp } from "../dom.js";
import { t } from "../i18n.js";
import { openSubDialog } from "../subdialog.js";
import type { Dict } from "../core/store/types.js";
import { draftForModel } from "./draft.js";
import {
  classLabel,
  hitKey,
  kindLabel,
  normalizeMaskText,
  renderMaskedText,
  type MaskHit,
  type MaskSpan,
} from "../feed/dlp-mask.js";

const ACTIONS = ["allow", "audit", "redact", "block"] as const;
type Action = (typeof ACTIONS)[number];

interface PreviewHit extends MaskHit {
  action: Action;
  confidence?: number;
}

interface PreviewClass {
  dataClass: string;
  enabled: boolean;
  action: Action;
  threshold: number;
  count: number;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function actionOf(value: unknown): Action {
  return ACTIONS.includes(value as Action) ? (value as Action) : "redact";
}

function actionLabel(action: Action): string {
  return t("web.dlp.prompt.action." + action);
}

function parseHits(data: Dict): PreviewHit[] {
  if (!Array.isArray(data.hits)) return [];
  return data.hits
    .filter((x): x is Dict => !!x && typeof x === "object")
    .map((x) => ({
      dataClass: str(x.dataClass),
      kind: str(x.kind),
      surface: "message",
      messageIdx: 0,
      role: "user",
      field: "prompt",
      start: num(x.start),
      end: num(x.end),
      replacement: str(x.replacement),
      outText: typeof x.outText === "string" && x.outText ? x.outText : undefined,
      preview: typeof x.preview === "string" && x.preview ? x.preview : undefined,
      where: t("web.dlp.prompt.where"),
      action: actionOf(x.action),
      confidence: num(x.confidence),
    }))
    .filter((h) => h.dataClass && h.replacement);
}

function parseClasses(data: Dict): PreviewClass[] {
  if (!Array.isArray(data.classes)) return [];
  return data.classes
    .filter((x): x is Dict => !!x && typeof x === "object")
    .map((x) => ({
      dataClass: str(x.dataClass),
      enabled: x.enabled === true,
      action: actionOf(x.action),
      threshold: num(x.threshold),
      count: num(x.count),
    }))
    .filter((c) => c.dataClass);
}

function spansOnResult(text: string, hits: PreviewHit[]): MaskSpan[] {
  const spans: MaskSpan[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.action === "audit" || hit.action === "allow") continue;
    const candidate = normalizeMaskText(hit.outText || hit.replacement);
    if (!candidate) continue;
    const at = text.indexOf(candidate, cursor);
    if (at < 0) continue;
    spans.push({
      start: at,
      end: at + candidate.length,
      hit,
      key: hitKey(hit),
      text: candidate,
    });
    cursor = at + candidate.length;
  }
  return spans;
}

function targetLabel(data: Dict): string {
  const target = (data.target && typeof data.target === "object" ? data.target : {}) as Dict;
  const host = str(target.host);
  if (!host) return t("web.dlp.prompt.target_unknown");
  if (target.trusted === true) return t("web.dlp.prompt.target_local", { host });
  return t("web.dlp.prompt.target_external", { host });
}

function chip(text: string): HTMLElement {
  return el("span", "dlp-prev-chip", text);
}

function hitRow(hit: PreviewHit): HTMLElement {
  const row = el("div", "dlp-prev-hit act-" + hit.action);
  row.appendChild(el("span", "dlp-prev-act", actionLabel(hit.action)));
  row.appendChild(el("span", "dlp-prev-class", classLabel(hit.dataClass)));
  const kind = kindLabel(hit.dataClass, hit.kind);
  if (kind) row.appendChild(el("span", "dlp-prev-kind", kind));
  row.appendChild(
    el("span", "dlp-prev-range", t("web.dlp.prompt.hit_range", { start: hit.start, end: hit.end })),
  );
  const repl = el("code", "dlp-prev-repl", normalizeMaskText(hit.outText || hit.replacement));
  row.appendChild(repl);
  if (hit.preview) {
    row.appendChild(el("span", "dlp-prev-preview", t("web.dlp.card_preview", { preview: hit.preview })));
  }
  return row;
}

function classRow(c: PreviewClass): HTMLElement {
  const row = el("div", "dlp-prev-classrow act-" + c.action);
  row.appendChild(el("span", "dlp-prev-class", classLabel(c.dataClass)));
  row.appendChild(el("span", "dlp-prev-act", actionLabel(c.action)));
  row.appendChild(
    el("span", "dlp-prev-state", t(c.enabled ? "web.dlp.prompt.class_enabled" : "web.dlp.prompt.class_disabled")),
  );
  row.appendChild(el("span", "dlp-prev-count", t("web.dlp.prompt.count", { count: c.count })));
  row.appendChild(
    el("span", "dlp-prev-threshold", t("web.dlp.prompt.threshold", { value: c.threshold.toFixed(2) })),
  );
  return row;
}

function section(title: string, cls: string): { box: HTMLElement; body: HTMLElement } {
  const box = el("section", "dlp-prev-sec " + cls);
  box.appendChild(el("h4", "dlp-prev-h", title));
  const body = el("div", "dlp-prev-body");
  box.appendChild(body);
  return { box, body };
}

function statusBanner(data: Dict, hits: PreviewHit[]): HTMLElement {
  const enabled = data.enabled !== false;
  const blocked = data.blocked === true;
  const changed = data.changed === true;
  const audited = data.audited === true;
  const total = num(data.total);
  let cls = "clean";
  let title = t("web.dlp.prompt.clean");
  let note = "";
  if (!enabled) {
    cls = "off";
    title = t("web.dlp.prompt.disabled");
  } else if (blocked) {
    cls = "blocked";
    title = t("web.dlp.prompt.blocked");
    const classes = Array.isArray(data.blockedClasses)
      ? data.blockedClasses.map((c) => classLabel(str(c))).join(", ")
      : "";
    note = t("web.dlp.prompt.blocked_note", { list: classes });
  } else if (changed || audited) {
    cls = "filtered";
    const masked = hits.filter((h) => h.action === "redact").length;
    const blockedCount = 0;
    const audit = hits.filter((h) => h.action === "audit").length;
    title = changed
      ? t("web.dlp.prompt.filtered", { count: total })
      : t("web.dlp.prompt.audit_only", { count: total });
    if (changed && audit > 0) {
      note = t("web.dlp.prompt.mixed", {
        count: total,
        masked,
        blocked: blockedCount,
        audit,
      });
    }
  } else if (total === 0) {
    title = t("web.dlp.prompt.clean");
  }
  const box = el("div", "dlp-prev-banner " + cls);
  box.appendChild(el("div", "dlp-prev-status", title));
  if (note) box.appendChild(el("div", "dlp-prev-note", note));
  return box;
}

function renderBody(root: HTMLElement, data: Dict, rawText: string): void {
  root.replaceChildren();
  root.classList.remove("dlp-preview-loading");
  root.classList.add("dlp-preview");
  const text = typeof data.text === "string" ? data.text : rawText;
  const hits = parseHits(data);
  const classes = parseClasses(data);
  const enabled = data.enabled !== false;

  root.appendChild(statusBanner(data, hits));

  const meta = el("div", "dlp-prev-meta");
  meta.appendChild(chip(t("web.dlp.prompt.target", { target: targetLabel(data) })));
  meta.appendChild(chip(t("web.dlp.prompt.mode", { mode: t("web.dlp.prompt.mode_" + str(data.mode)) })));
  if (data.failClosed === true) meta.appendChild(chip(t("web.dlp.prompt.failclosed")));
  if (data.pseudonymize === true) meta.appendChild(chip(t("web.dlp.prompt.pseudonymize")));
  root.appendChild(meta);

  if (!rawText.trim()) {
    root.appendChild(el("div", "dlp-prev-empty", t("web.dlp.prompt.empty")));
  }
  if (data.truncated === true) {
    root.appendChild(el("div", "dlp-prev-note", t("web.dlp.prompt.notice_truncated", { limit: 32768 })));
  }

  const result = section(t("web.dlp.prompt.result_title"), "dlp-prev-result");
  root.appendChild(result.box);
  if (data.blocked === true) {
    result.body.appendChild(el("div", "dlp-prev-note danger", t("web.dlp.prompt.result_blocked")));
  }
  const pre = el("div", "dlp-prev-text");
  if (enabled && text) {
    const spans = spansOnResult(text, hits);
    pre.appendChild(spans.length ? renderMaskedText(text, spans) : document.createTextNode(text));
  } else {
    pre.textContent = text;
  }
  result.body.appendChild(pre);

  const breakdown = section(t("web.dlp.prompt.breakdown_title"), "dlp-prev-breakdown");
  root.appendChild(breakdown.box);
  if (!hits.length) {
    breakdown.body.appendChild(el("div", "detail", t("web.dlp.prompt.no_hits")));
  } else {
    for (const hit of hits) breakdown.body.appendChild(hitRow(hit));
  }
  const truncated = num(data.hitsTruncated);
  if (truncated > 0) {
    breakdown.body.appendChild(
      el("div", "dlp-prev-note", t("web.dlp.prompt.truncated", { count: truncated })),
    );
  }

  const policy = section(t("web.dlp.prompt.policy_title"), "dlp-prev-policy");
  root.appendChild(policy.box);
  for (const c of classes) policy.body.appendChild(classRow(c));
}

async function openPromptDlpPreview(): Promise<void> {
  const rawText = draftForModel(inp ? inp.value : "");
  const root = el("div", "dlp-preview dlp-preview-loading", t("web.dlp.prompt.loading"));
  openSubDialog(t("web.dlp.prompt.title"), root);
  const r = await api<Dict>("/api/dlp/preview", { method: "POST", body: { text: rawText } });
  if (!r.ok || !r.data) {
    root.replaceChildren(
      el("div", "dlp-prev-banner blocked", t("web.dlp.prompt.error", { error: String(r.status || "network") })),
    );
    return;
  }
  renderBody(root, r.data, rawText);
}

const wired = new WeakSet<HTMLElement>();

function decorate(): HTMLButtonElement | null {
  const btn = document.getElementById("promptDlpBtn") as HTMLButtonElement | null;
  if (!btn) return null;
  if (!wired.has(btn)) {
    wired.add(btn);
    if (!btn.querySelector("svg")) btn.appendChild(icon("shield"));
    btn.addEventListener("click", () => void openPromptDlpPreview());
  }
  const label = t("web.dlp.prompt.btn");
  btn.title = label;
  btn.setAttribute("aria-label", label);
  return btn;
}

/** Подвязать кнопку-щит; идемпотентно, можно звать из тестов/локализации. */
export function initPromptDlp(): void {
  decorate();
}

if (typeof document !== "undefined") initPromptDlp();
