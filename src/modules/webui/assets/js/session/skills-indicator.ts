// Индикатор загруженных скиллов в композере (веб-UI).
//
// Само-инициализируется при импорте (как composer-draft.ts): ищет #skillsBtn
// в DOM и заполняет Lucide-иконкой + счётчиком, навешивает тултип.
// Источник истины — SSE-событие `skills`: с sessionId оно адресует конкретную
// вкладку, без sessionId — легаси-глобальный набор для всех.
import { el, icon, attachTooltip } from "../dom.js";
import { t } from "../i18n.js";
import { hooks, session } from "../store.js";
import type { Dict } from "../core/store/types.js";

interface LoadedSkill {
  name: string;
  kind: string;
}

const bySession = new Map<string, LoadedSkill[]>();
let globalLoaded: LoadedSkill[] = [];

const host = document.getElementById("skillsBtn") as HTMLButtonElement | null;

function current(): LoadedSkill[] {
  const id = session.activeSessionId;
  const own = id ? bySession.get(id) : undefined;
  return own ?? globalLoaded;
}

function kindLabel(kind: string): string {
  const key = `web.composer.skill_kind_${kind}`;
  const v = t(key);
  return v === key ? kind : v;
}

function render(): void {
  if (!host) return;
  const loaded = current();
  host.hidden = loaded.length === 0;
  const badge = host.querySelector<HTMLElement>(".skills-badge");
  if (badge) {
    badge.textContent = loaded.length > 0 ? String(loaded.length) : "";
  }
  host.setAttribute("aria-label", t("web.composer.skills_aria", { count: loaded.length }));
}

function buildTooltip(): Node {
  const frag = el("div", "qtip");
  const head = el("div", "qtip-row");
  const loaded = current();
  head.appendChild(el("span", "ctip-label", t("web.composer.skills_title")));
  head.appendChild(el("span", "ctip-pct", String(loaded.length)));
  frag.appendChild(head);
  const note = el("div", "qtip-row qtip-note");
  note.appendChild(el("span", "ctip-label", t("web.composer.skills_note")));
  frag.appendChild(note);
  for (const s of loaded) {
    const row = el("div", "qtip-row qtip-skill");
    row.appendChild(el("span", "ctip-skill-name", s.name));
    row.appendChild(el("span", "ctip-skill-kind", kindLabel(s.kind)));
    frag.appendChild(row);
  }
  return frag;
}

export function applySkillsEvent(d: Dict): void {
  const list = Array.isArray(d.skills)
    ? d.skills.map((s) => ({ name: String(s.name), kind: String(s.kind ?? "global") }))
    : [];
  const sid = typeof d.sessionId === "string" ? d.sessionId : undefined;
  if (sid) bySession.set(sid, list);
  else globalLoaded = list;
  render();
}

export function refreshSkillsIndicatorI18n(): void {
  render();
}

if (host) {
  host.replaceChildren(icon("biceps-flexed"), el("span", "skills-badge", ""));
  attachTooltip(host, buildTooltip);
  host.addEventListener("click", () => hooks.openSettingsAt?.("skills"));
  render();
}
