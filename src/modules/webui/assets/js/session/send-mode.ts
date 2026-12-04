// Composer send mode for a busy session: queue only (`strip`) or steer into the
// current turn (`steer`). The choice is a client preference; the server stores
// the chosen mode per message, so reloads and other tabs agree.
import { t } from "../i18n.js";

export type SendMode = "strip" | "steer";

const STORAGE_KEY = "mma.web.sendMode";
let memoryMode: SendMode = "strip";

/** Persisted preference; legacy `chat` migrates to `steer` once. */
export function sendMode(): SendMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "chat") {
      setSendMode("steer");
      return "steer";
    }
    const mode = raw === "steer" ? "steer" : "strip";
    memoryMode = mode;
    return mode;
  } catch {
    return memoryMode;
  }
}

export function setSendMode(mode: SendMode): void {
  memoryMode = mode;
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
  const steer = sendMode() === "steer";
  btn.textContent = t(steer ? "web.input.send_mode_steer_short" : "web.input.send_mode_strip_short");
  btn.title = t(steer ? "web.input.send_mode_steer" : "web.input.send_mode_strip");
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-pressed", steer ? "true" : "false");
  btn.classList.toggle("on", steer);
}

/** Binds the composer toggle once; safe when the node is absent (tests). */
export function initSendMode(onChange?: () => void): void {
  const btn = document.getElementById("sendModeBtn");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      setSendMode(sendMode() === "steer" ? "strip" : "steer");
      renderSendModeButton();
      // Mid-turn toggle: repaint the Stop affordance in the same tick.
      onChange?.();
    });
  }
  renderSendModeButton();
}
