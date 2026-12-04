// Steering UI helpers, extracted from the 300-line composer.
import { el, icon, sendBtn } from "../dom.js";
import { t } from "../i18n.js";
import {
  appendTo,
  finishMd,
  finishThink,
  resetTurnText,
  scrollToBottom,
  userBlock,
} from "../feed.js";
import { sendMode } from "./send-mode.js";

/** Closes the current stream block and appends a user message in the transcript. */
export function appendUserBlock(
  feed: HTMLElement | null,
  text: string,
  images: string[] = [],
): HTMLElement | null {
  if (!feed) return null;
  finishMd(feed);
  resetTurnText(feed);
  finishThink(feed);
  const block = userBlock(text, images);
  appendTo(feed, block);
  scrollToBottom();
  return block;
}

export function newClientId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function shouldSteer(): boolean {
  return sendMode() === "steer";
}

/** Send button label/icon while the own turn is running. */
export function steerButton(own: boolean): { label: string; stop: boolean } {
  const steering = own && shouldSteer();
  return {
    label: steering || !own ? t("web.input.send") : t("web.input.stop"),
    stop: own && !steering,
  };
}

/**
 * Reflects the busy state on both controls: the primary Send/Stop button keeps
 * its old contract, while steering gets a dedicated Stop control — otherwise a
 * running steer turn had no way to interrupt from the composer.
 */
export function applyStopAffordance(own: boolean): void {
  const stopBtn = document.getElementById("stopBtn");
  if (stopBtn) {
    stopBtn.hidden = !(own && shouldSteer());
    stopBtn.title = t("web.input.stop");
    stopBtn.setAttribute("aria-label", t("web.input.stop"));
    stopBtn.textContent = "";
    stopBtn.appendChild(icon("square"));
  }
  if (!sendBtn) return;
  const { label, stop } = steerButton(own);
  sendBtn.textContent = "";
  sendBtn.appendChild(icon(stop ? "square" : "arrow-up"));
  sendBtn.classList.toggle("busy", stop);
  sendBtn.title = label;
  sendBtn.setAttribute("aria-label", label);
}

/** Right after the server accepted a steered correction. */
export function appendSteeredBlock(
  feed: HTMLElement | null,
  text: string,
  images: string[],
  clientId: string,
  postedUser?: HTMLElement | null,
): void {
  postedUser?.remove();
  // SSE `add` может прийти раньше HTTP-ответа и уже нарисовать блок.
  const duplicate = Array.from(document.querySelectorAll<HTMLElement>("[data-steer-id]")).some(
    (node) => node.dataset.steerId === clientId,
  );
  if (duplicate) return;
  const block = appendUserBlock(feed, text, images);
  if (!block) return;
  block.dataset.steerId = clientId;
  block.appendChild(el("div", "u-steer-chip", t("web.input.steering")));
}
