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

/** Кап на число сессий: закрытые вкладки не должны копить списки вечно. */
const MAX_SESSIONS = 50;

/** Кнопка ищется лениво: модуль переиспользуется в тестах с разным document. */
const decorated = new WeakSet<HTMLElement>();

function ensureHost(): HTMLButtonElement | null {
  const host = document.getElementById("skillsBtn") as HTMLButtonElement | null;
  if (!host) return null;
  if (!decorated.has(host)) {
    decorated.add(host);
    host.replaceChildren(icon("biceps-flexed"), el("span", "skills-badge", ""));
    attachTooltip(host, buildTooltip);
    host.addEventListener("click", () => hooks.openSettingsAt?.("skills"));
  }
  return host;
}

function current(): LoadedSkill[] {
  const id = session.activeSessionId;
  // Активная сессия показывает только свой набор: легаси-глобальный список не
  // должен протекать в чужую вкладку.
  if (id) return bySession.get(id) ?? globalLoaded;
  return globalLoaded;
}

function kindLabel(kind: string): string {
  const key = `web.composer.skill_kind_${kind}`;
  const v = t(key);
  return v === key ? kind : v;
}

function render(): void {
  const host = ensureHost();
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
  if (sid) {
    // Перезапись существующего ключа не меняет порядок: сначала удаляем,
    // чтобы Map работал как LRU по последнему событию.
    bySession.delete(sid);
    bySession.set(sid, list);
    while (bySession.size > MAX_SESSIONS) {
      const first = bySession.keys().next();
      if (first.done) break;
      bySession.delete(first.value);
    }
  } else {
    // Легаси-событие без sessionId — набор для всех вкладок; старые per-session
    // записи снимаем, иначе активная сессия покажет устаревший список.
    globalLoaded = list;
    bySession.clear();
  }
  render();
}

/** Вкладка сессии закрыта: её список больше не нужен. */
export function forgetSkillsSession(sid: string): void {
  if (!sid) return;
  bySession.delete(sid);
  render();
}

/** Всех вкладок нет (пустой экран): сбрасываем и per-session кэш. */
export function clearSkillsSessions(): void {
  bySession.clear();
  render();
}

export function refreshSkillsIndicatorI18n(): void {
  render();
}

render();
