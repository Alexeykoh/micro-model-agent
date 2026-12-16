// Structured editor for `security.dataPolicy.customRules`: one card per regex
// rule instead of a small raw-JSON textarea. Validates locally before posting.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";

interface RuleRow {
  name: string;
  pattern: string;
  flags: string;
  dataClass: string;
  confidence: string;
}

const CLASSES = ["pii", "secret", "path", "machine", "env", "file-content"] as const;
const FLAG_KEYS = ["i", "m", "s", "u"] as const;

function toRow(raw: unknown): RuleRow {
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Dict) : {};
  return {
    name: typeof rec.name === "string" ? rec.name : "",
    pattern: typeof rec.pattern === "string" ? rec.pattern : "",
    flags: typeof rec.flags === "string" ? rec.flags : "",
    dataClass: typeof rec.dataClass === "string" ? rec.dataClass : "pii",
    confidence: rec.confidence == null ? "" : String(rec.confidence),
  };
}

function allowedFlags(raw: string): string {
  return FLAG_KEYS.filter((f) => raw.includes(f)).join("");
}

function validateRow(row: RuleRow): string | null {
  const name = row.name.trim();
  if (!name) return t("web.settings.custom_rules.name_required");
  if (name.length > 64) return t("web.settings.custom_rules.name_too_long");
  if (!row.pattern) return t("web.settings.custom_rules.pattern_required");
  if (row.pattern.length > 500) return t("web.settings.custom_rules.pattern_too_long");
  try {
    new RegExp(row.pattern, allowedFlags(row.flags));
  } catch {
    return t("web.settings.custom_rules.bad_regex");
  }
  if (row.confidence.trim() !== "") {
    const n = Number(row.confidence);
    if (!Number.isFinite(n) || n < 0.05 || n > 1) {
      return t("web.settings.custom_rules.bad_confidence");
    }
  }
  return null;
}

/** Build a compact card-based editor for custom regex rules. */
export function customRulesEditor(value: unknown, ctx: Dict): HTMLElement {
  const rows: RuleRow[] = Array.isArray(value) ? value.map(toRow) : [];
  const wrap = el("div", "rulesctl ctl-block");
  const list = el("div", "rules-list");
  const error = el("div", "json-err");
  error.hidden = true;

  const build = (): { ok: boolean; value: unknown[]; reason?: string } => {
    const out: unknown[] = [];
    for (const row of rows) {
      const reason = validateRow(row);
      if (reason) return { ok: false, value: [], reason };
      const item: Dict = {
        name: row.name.trim(),
        pattern: row.pattern,
        dataClass: row.dataClass,
      };
      const flags = allowedFlags(row.flags);
      if (flags) item.flags = flags;
      if (row.confidence.trim() !== "") item.confidence = Number(row.confidence);
      out.push(item);
    }
    return { ok: true, value: out };
  };

  const sync = (): boolean => {
    const built = build();
    if (!built.ok) {
      error.hidden = false;
      error.textContent = built.reason || "";
      return false;
    }
    error.hidden = true;
    error.textContent = "";
    ctx.post(JSON.stringify(built.value));
    return true;
  };

  const field = (label: string, control: HTMLElement, cls = ""): HTMLElement => {
    const box = el("div", `rule-field${cls ? ` ${cls}` : ""}`);
    box.appendChild(el("span", "rule-label", label));
    box.appendChild(control);
    return box;
  };

  const card = (row: RuleRow, index: number): HTMLElement => {
    const box = el("div", "rule-card");
    box.dataset.index = String(index);
    const head = el("div", "rule-head");
    const nameInput = el("input");
    nameInput.type = "text";
    nameInput.value = row.name;
    nameInput.placeholder = t("web.settings.custom_rules.name_placeholder");
    nameInput.setAttribute("aria-label", `${ctx.label}: ${t("web.settings.custom_rules.name")}`);
    nameInput.addEventListener("input", () => {
      row.name = nameInput.value;
    });
    nameInput.addEventListener("change", () => {
      row.name = nameInput.value;
      sync();
    });
    head.appendChild(field(t("web.settings.custom_rules.name"), nameInput, "rule-name"));
    const rm = el("button", "table-rm linkbtn", "✕");
    rm.type = "button";
    rm.setAttribute("aria-label", `${ctx.label}: ${t("web.settings.custom_rules.remove")} ${row.name || index + 1}`);
    rm.addEventListener("click", () => {
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      sync();
      draw();
    });
    head.appendChild(rm);
    box.appendChild(head);

    const pattern = el("textarea");
    pattern.rows = 2;
    pattern.value = row.pattern;
    pattern.placeholder = t("web.settings.custom_rules.pattern_placeholder");
    pattern.setAttribute("aria-label", `${ctx.label}: ${t("web.settings.custom_rules.pattern")}`);
    pattern.addEventListener("input", () => {
      row.pattern = pattern.value;
    });
    pattern.addEventListener("change", () => {
      row.pattern = pattern.value;
      sync();
    });
    box.appendChild(field(t("web.settings.custom_rules.pattern"), pattern, "rule-pattern"));

    const meta = el("div", "rule-meta");
    const cls = el("select");
    cls.setAttribute("aria-label", `${ctx.label}: ${t("web.settings.custom_rules.class")}`);
    for (const c of CLASSES) {
      const opt = el("option", "", c);
      opt.value = c;
      if (c === row.dataClass) opt.selected = true;
      cls.appendChild(opt);
    }
    cls.value = row.dataClass;
    cls.addEventListener("change", () => {
      row.dataClass = cls.value;
      sync();
    });
    meta.appendChild(field(t("web.settings.custom_rules.class"), cls));

    const conf = el("input");
    conf.type = "number";
    conf.min = "0.05";
    conf.max = "1";
    conf.step = "0.01";
    conf.value = row.confidence;
    conf.placeholder = "0.85";
    conf.setAttribute("aria-label", `${ctx.label}: ${t("web.settings.custom_rules.confidence")}`);
    conf.addEventListener("input", () => {
      row.confidence = conf.value;
    });
    conf.addEventListener("change", () => {
      row.confidence = conf.value;
      sync();
    });
    meta.appendChild(field(t("web.settings.custom_rules.confidence"), conf));

    const flagsBox = el("div", "rule-flags");
    const active = new Set(allowedFlags(row.flags).split(""));
    for (const flag of FLAG_KEYS) {
      const label = el("label", "rule-flag");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = active.has(flag);
      cb.setAttribute("aria-label", `${ctx.label}: flags ${flag}`);
      cb.addEventListener("change", () => {
        if (cb.checked) active.add(flag);
        else active.delete(flag);
        row.flags = FLAG_KEYS.filter((f) => active.has(f)).join("");
        sync();
      });
      label.appendChild(cb);
      label.appendChild(el("span", "", flag));
      flagsBox.appendChild(label);
    }
    meta.appendChild(field(t("web.settings.custom_rules.flags"), flagsBox, "rule-flags-field"));
    box.appendChild(meta);
    return box;
  };

  const draw = () => {
    list.textContent = "";
    if (rows.length === 0) {
      list.appendChild(el("div", "rules-empty", t("web.settings.custom_rules.empty")));
    } else {
      rows.forEach((row, i) => list.appendChild(card(row, i)));
    }
  };

  draw();
  wrap.appendChild(list);
  wrap.appendChild(error);
  const add = el("button", "rules-add linkbtn", `+ ${t("web.settings.custom_rules.add")}`);
  add.type = "button";
  add.addEventListener("click", () => {
    rows.push({ name: "", pattern: "", flags: "", dataClass: "pii", confidence: "" });
    draw();
    const inputs = list.querySelectorAll<HTMLInputElement>(".rule-name input");
    inputs[inputs.length - 1]?.focus();
  });
  wrap.appendChild(add);
  return wrap;
}
