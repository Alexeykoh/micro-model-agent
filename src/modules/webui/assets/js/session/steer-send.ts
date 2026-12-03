// Steering UI helpers, extracted from the 300-line composer.
import { el } from "../dom.js";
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
