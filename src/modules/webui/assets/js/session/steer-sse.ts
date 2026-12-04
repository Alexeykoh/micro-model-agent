// SSE `steer` handler: снимает метку «в ходе» после инъекции и показывает
// fallback, если сообщение ушло в обычную очередь.
import { api } from "../api.js";
import type { Dict } from "../core/store/types.js";
import { t } from "../i18n.js";
import { tabs as tabState } from "../store.js";
import { appendUserBlock } from "./steer-send.js";

function block(id: string, clientId: string): HTMLElement | null {
  const root = document.querySelector("#msgs");
  if (!root) return null;
  const all = Array.from(root.querySelectorAll<HTMLElement>("[data-steer-id]"));
  return (
    all.find((n) => n.dataset.steerId === clientId || n.dataset.steerId === id) ?? null
  );
}

/**
 * Boot/reconnect: сервер держит неизъятые steer-элементы, а SSE их не повторяет.
 * Проигрываем снимок через тот же обработчик — upsert по clientId/id не даёт
 * дублей, а отсутствие ответа (старый сервер) просто ничего не рисует.
 */
export async function loadSteer(tab: Dict | null): Promise<void> {
  const sessionId = String(tab?.id ?? "");
  if (!sessionId) return;
  const r = await api<Dict>(`/api/steer?sessionId=${encodeURIComponent(sessionId)}`);
  if (!r.ok || !Array.isArray(r.data?.items)) return;
  for (const raw of r.data.items) {
    const item = raw as Dict;
    onSteerEvent({
      action: "add",
      sessionId: String(item.sessionId ?? sessionId),
      id: String(item.id ?? ""),
      clientId: String(item.clientId ?? ""),
      text: String(item.text ?? ""),
    });
  }
}

/** Upsert-by-clientId: повторное `add` из SSE у отправителя не создаёт дубль. */
export function onSteerEvent(d: Dict): void {
  const action = String(d.action || "");
  const id = String(d.id || "");
  const clientId = String(d.clientId || "");
  const node = block(id, clientId);
  if (action === "add") {
    if (node || !d.text) return;
    // Other tabs: strict session lookup — never fall back to the active feed,
    // otherwise a steer for session A lands in an unrelated session B.
    const sessionId = String(d.sessionId || "");
    const tab = tabState.tabs.find((x) => x.id === sessionId);
    const feed = tab?.feed as HTMLElement | undefined;
    if (!feed) return;
    const added = appendUserBlock(feed, String(d.text));
    if (!added) return;
    added.dataset.steerId = clientId || id;
    added.appendChild(Object.assign(document.createElement("div"), {
      className: "u-steer-chip",
      textContent: t("web.input.steering"),
    }));
    return;
  }
  if (!node) return;
  const chip = node.querySelector(".u-steer-chip");
  if (action === "consume") {
    chip?.remove();
    delete node.dataset.steerId;
  } else if (action === "fallback") {
    if (chip) chip.textContent = t("web.queue.pending");
    else node.appendChild(Object.assign(document.createElement("div"), {
      className: "u-steer-chip",
      textContent: t("web.queue.pending"),
    }));
  }
}
