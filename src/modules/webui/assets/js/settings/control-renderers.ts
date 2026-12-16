// Вынесено из `controls.ts`: рендереры элементов управления. Реэкспорт оттуда сохранён.
// Generic settings controls for the `mma web` settings modal (`settings.js`).
// One renderer per registry `valueType`; rows, labels and descriptions stay in
// `settings.js` (same `row`/`el` styling). Structured editors (`tags`/
// `checkboxes`/`table`) live in `./editors.js`. Never uses innerHTML — all user
// or config data goes through `textContent` (XSS rule).
import { el, makeToggle } from "../dom.js";
import { t } from "../i18n.js";
import { playCue } from "../sounds.js";
import type { Dict } from "../core/store/types.js";
import { tagsEditor, checkboxEditor, tableEditor } from "./editors.js";
import { customRulesEditor } from "./rules-editor.js";

export interface JsonValidation {
  ok: boolean;
  error?: string;
}

// Validate raw JSON text without posting. Empty input is invalid (the backend
// would reject it too); the caller shows `error` inline and skips the POST.
export function validateJson(text: unknown): JsonValidation {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return { ok: false, error: "required" };
  try {
    JSON.parse(raw);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "invalid JSON" };
  }
}

function textInput(label: string, value: string): HTMLInputElement {
  const input = el("input");
  input.setAttribute("aria-label", label);
  input.value = value;
  return input;
}

// Dropdown fed by a *live* source (`models`/`providers` from `/api`), not by a
// static `enumValues`. An empty selection posts `""` (unset → use active). A
// stored value missing from the list stays selectable. No options available
// (boot / 503) degrades to a plain text input so the user is never trapped.
function selectEditor(value: unknown, ctx: Dict, editor: Dict): HTMLElement {
  const source = editor.optionsSource;
  const opts: string[] = source === "providers" ? ctx.providerOptions || [] : ctx.modelOptions || [];
  const current = typeof value === "string" ? value : "";
  if (!opts.length) {
    const input = textInput(ctx.label, current);
    input.addEventListener("change", () => ctx.post(input.value));
    return input;
  }
  const sel = el("select");
  sel.setAttribute("aria-label", ctx.label);
  const none = el("option", "", ctx.emptyLabel || "—");
  none.value = "";
  sel.appendChild(none);
  const seen = new Set([""]);
  opts.forEach((v: string) => {
    if (seen.has(v)) return;
    seen.add(v);
    const o = el("option", "", v);
    o.value = v;
    if (v === current) o.selected = true;
    sel.appendChild(o);
  });
  if (current && !seen.has(current)) {
    const o = el("option", "", current);
    o.value = current;
    o.selected = true;
    sel.appendChild(o);
  }
  // Set explicitly: some DOM implementations don't reflect per-option
  // `selected` set before the option is attached to the select.
  sel.value = current || "";
  sel.addEventListener("change", () => ctx.post(sel.value));
  return sel;
}

// `def`: registry entry ({valueType, enum, min, max, step, readOnly}).
// `value`: current config value at the key (`getPath` result).
// `ctx`: { label, enumLabel(v), post(rawValue) } — `post` is `settings.js`
// `postConfig`, injected so this module never touches the API directly.
export function controlFor(def: Dict, value: unknown, ctx: Dict): HTMLElement {
  if (def.readOnly) {
    const ro = el("span", "val dim", value == null ? "—" : String(value));
    if (value != null) ro.title = String(value);
    return ro;
  }
  if (def.valueType === "bool") {
    return makeToggle(!!value, (next) => {
      ctx.post(next);
      return true;
    });
  }
  if (def.valueType === "enum") {
    const sel = el("select");
    sel.setAttribute("aria-label", ctx.label);
    (def.enum || []).forEach((v: string) => {
      const o = el("option", "", ctx.enumLabel(v));
      o.value = v;
      if (v === value) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener("change", () => ctx.post(sel.value));
    return sel;
  }
  if (def.key === "ui.sounds.volume") {
    const wrap = el("div", "volume-ctl");
    const minus = el("button", "btn volume-btn", "-");
    const input = textInput(ctx.label, value == null ? "50%" : String(value) + "%");
    input.type = "text";
    input.readOnly = true;
    const plus = el("button", "btn volume-btn", "+");
    const postVal = (n: number): void => {
      const clamped = Math.max(0, Math.min(100, Math.round(n / 10) * 10));
      input.value = clamped + "%";
      ctx.post(clamped);
      try { playCue("done", clamped); } catch { /* ignore */ }
    };
    minus.addEventListener("click", () => postVal(Number(String(input.value).replace("%", "")) - 10));
    plus.addEventListener("click", () => postVal(Number(String(input.value).replace("%", "")) + 10));
    wrap.appendChild(minus);
    wrap.appendChild(input);
    wrap.appendChild(plus);
    return wrap;
  }
  if (def.valueType === "int") {
    const input = textInput(ctx.label, value == null ? "" : String(value));
    input.type = "number";
    if (def.min != null) input.min = String(def.min);
    if (def.max != null) input.max = String(def.max);
    if (def.step != null) input.step = String(def.step);
    input.addEventListener("change", () => ctx.post(input.value));
    return input;
  }
  if (def.valueType === "share") {
    const input = textInput(ctx.label, value == null ? "" : Math.round(Number(value) * 100) + "%");
    input.addEventListener("change", () => ctx.post(input.value));
    return input;
  }
  const editor = def.editor;
  if (editor && editor.kind === "select") {
    return selectEditor(value, ctx, editor);
  }
  if (editor && editor.kind === "tags" && (def.valueType === "list" || def.valueType === "json")) {
    return tagsEditor(value, ctx, editor);
  }
  if (editor && editor.kind === "checkboxes") {
    return checkboxEditor(value, ctx, editor);
  }
  if (editor && editor.kind === "rules") {
    return customRulesEditor(value, ctx);
  }
  if (editor && editor.kind === "table") {
    return tableEditor(value, ctx, editor);
  }
  if (def.valueType === "list") {
    const shown = Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value);
    const input = textInput(ctx.label, shown);
    input.placeholder = t("web.settings.list_placeholder");
    // The backend splits the raw comma string — post it verbatim.
    input.addEventListener("change", () => ctx.post(input.value));
    return input;
  }
  if (def.valueType === "json") {
    const wrap = el("div", "jsonctl");
    const area = el("textarea");
    area.setAttribute("aria-label", ctx.label);
    area.rows = 3;
    area.value = value == null ? "" : JSON.stringify(value, null, 2);
    const err = el("div", "json-err");
    err.hidden = true;
    area.addEventListener("input", () => {
      const r = validateJson(area.value);
      err.hidden = r.ok;
      err.textContent = r.ok ? "" : String(r.error || "invalid JSON");
    });
    // Post only when valid — an invalid draft stays editable, no error toast.
    area.addEventListener("change", () => {
      if (validateJson(area.value).ok) ctx.post(area.value.trim());
      else area.focus();
    });
    wrap.appendChild(area);
    wrap.appendChild(err);
    return wrap;
  }
  const input = textInput(ctx.label, value == null ? "" : String(value));
  input.addEventListener("change", () => ctx.post(input.value));
  return input;
}

