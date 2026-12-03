// SSE `steer` handler: снимает метку «в ходе» после инъекции и показывает
// fallback, если сообщение ушло в обычную очередь.
import type { Dict } from "../core/store/types.js";
import { t } from "../i18n.js";

function block(id: string, clientId: string): HTMLElement | null {
  const root = document.querySelector("#msgs");
  if (!root) return null;
  const all = Array.from(root.querySelectorAll<HTMLElement>("[data-steer-id]"));
  return (
    all.find((n) => n.dataset.steerId === clientId || n.dataset.steerId === id) ?? null
  );
}

/** Upsert-by-clientId: повторное `add` из SSE у отправителя не создаёт дубль. */
export function onSteerEvent(d: Dict): void {
  const action = String(d.action || "");
  const id = String(d.id || "");
  const clientId = String(d.clientId || "");
  const node = block(id, clientId);
  if (action === "add") {
    if (node || !d.text) return;
    // Другие вкладки: блок добавит общий путь user-события; здесь только
    // помечаем, чтобы не дублировать локальный optimistic-блок.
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
