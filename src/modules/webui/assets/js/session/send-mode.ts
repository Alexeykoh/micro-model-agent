// Composer send mode for a busy session: queue only (`strip`) or queue + chat
// (`chat`). The choice is a client preference, but the server stores it per
// message (`QueuedMessage.display`), so every tab and a reload agree.
import { t } from "../i18n.js";

export type SendMode = "strip" | "chat";

const STORAGE_KEY = "mma.web.sendMode";

/** Persisted preference; `chat` only when explicitly chosen. */
export function sendMode(): SendMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === "chat" ? "chat" : "strip";
  } catch {
    return "strip";
  }
}

export function setSendMode(mode: SendMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* storage disabled — mode lives for this page only */
  }
}

/** Repaints label, title and aria-pressed from the current mode. */
export function renderSendModeButton(): void {
  const btn = document.getElementById("sendModeBtn") as HTMLButtonElement | null;
  if (!btn) return;
  const chat = sendMode() === "chat";
  btn.textContent = t(chat ? "web.input.send_mode_chat_short" : "web.input.send_mode_strip_short");
  btn.title = t(chat ? "web.input.send_mode_chat" : "web.input.send_mode_strip");
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-pressed", chat ? "true" : "false");
  btn.classList.toggle("on", chat);
}

/** Binds the composer toggle once; safe when the node is absent (tests). */
export function initSendMode(): void {
  const btn = document.getElementById("sendModeBtn");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      setSendMode(sendMode() === "chat" ? "strip" : "chat");
      renderSendModeButton();
    });
  }
  renderSendModeButton();
}
