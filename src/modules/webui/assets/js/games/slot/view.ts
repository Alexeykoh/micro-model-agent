// DOM shell for the virtual slot machine: themed modal, canvas stage, the
// visible mascot, the lever and the credit/bet controls. Drawing lives in
// scene.ts; the game loop lives in index.ts.
import { el, icon } from "../../dom.js";
import { t } from "../../i18n.js";
import { PAYOUT, SYMBOLS } from "./logic.js";

export interface SlotView {
  root: HTMLDivElement;
  stage: HTMLDivElement;
  canvas: HTMLCanvasElement;
  lever: HTMLButtonElement;
  balance: HTMLElement;
  bet: HTMLElement;
  status: HTMLElement;
  less: HTMLButtonElement;
  more: HTMLButtonElement;
  spin: HTMLButtonElement;
  refill: HTMLButtonElement;
}

export interface SlotHandlers {
  onClose: () => void;
  onSpin: () => void;
  onBet: (delta: number) => void;
  onRefill: () => void;
}

export function buildView(handlers: SlotHandlers): SlotView {
  const root = el("div", "game-overlay slot-overlay") as HTMLDivElement;
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "slotTitle");

  const box = el("div", "game-box slot-box");
  const top = el("div", "game-top");
  const title = el("span", "game-title", t("web.slot.title"));
  title.id = "slotTitle";
  const balanceWrap = el("span", "game-stat");
  balanceWrap.appendChild(el("span", "game-stat-label", t("web.slot.balance")));
  const balance = el("b", null, "100");
  balanceWrap.appendChild(balance);
  const close = el("button", "game-close") as HTMLButtonElement;
  close.type = "button";
  close.appendChild(icon("x"));
  close.title = t("web.slot.close");
  close.setAttribute("aria-label", t("web.slot.close"));
  close.addEventListener("click", handlers.onClose);
  top.append(title, balanceWrap, close);

  const stage = el("div", "slot-stage") as HTMLDivElement;
  const canvas = document.createElement("canvas");
  canvas.className = "slot-canvas";
  canvas.setAttribute("aria-label", t("web.slot.title"));
  // The lever is drawn on the canvas together with the mascot; this button is
  // only its accessible, keyboard-reachable hit target.
  const lever = el("button", "slot-lever") as HTMLButtonElement;
  lever.type = "button";
  lever.title = t("web.slot.lever");
  lever.setAttribute("aria-label", t("web.slot.lever"));
  lever.appendChild(icon("refresh"));
  lever.addEventListener("click", handlers.onSpin);
  stage.append(canvas, lever);

  const status = el("div", "slot-status");
  status.setAttribute("aria-live", "polite");
  status.textContent = t("web.slot.ready");

  const paytable = el("div", "slot-paytable");
  for (const id of SYMBOLS) {
    const row = el("span", "slot-pay-row");
    row.appendChild(el("span", `slot-pay-sym pay-${id}`));
    row.appendChild(el("span", "slot-pay-name", t(`web.slot.sym.${id}`)));
    row.appendChild(el("span", "slot-pay-x", `×${PAYOUT[id]}`));
    paytable.appendChild(row);
  }

  const controls = el("div", "slot-controls");
  const less = el("button", "slot-step") as HTMLButtonElement;
  less.type = "button";
  less.textContent = "−";
  less.setAttribute("aria-label", t("web.slot.bet_less"));
  less.addEventListener("click", () => handlers.onBet(-1));
  const betWrap = el("span", "slot-bet");
  betWrap.appendChild(el("span", "slot-bet-label", t("web.slot.bet")));
  const bet = el("b", null, "1");
  betWrap.appendChild(bet);
  const more = el("button", "slot-step") as HTMLButtonElement;
  more.type = "button";
  more.textContent = "+";
  more.setAttribute("aria-label", t("web.slot.bet_more"));
  more.addEventListener("click", () => handlers.onBet(1));
  const refill = el("button", "slot-refill") as HTMLButtonElement;
  refill.type = "button";
  refill.textContent = t("web.slot.refill");
  refill.addEventListener("click", handlers.onRefill);
  const spin = el("button", "slot-spin") as HTMLButtonElement;
  spin.type = "button";
  spin.textContent = t("web.slot.spin");
  spin.addEventListener("click", handlers.onSpin);
  controls.append(less, betWrap, more, spin, refill);

  box.append(top, stage, status, paytable, controls);
  root.appendChild(box);
  root.addEventListener("click", (e: MouseEvent) => {
    if (e.target === root) handlers.onClose();
  });
  document.body.appendChild(root);
  return { root, stage, canvas, lever, balance, bet, status, less, more, spin, refill };
}

export function paintSlot(view: SlotView, balance: number, bet: number): void {
  view.balance.textContent = String(balance);
  view.bet.textContent = String(bet);
}

/** Re-apply copy after a locale switch (the modal is built once). */
export function applySlotI18n(view: SlotView): void {
  const title = view.root.querySelector<HTMLElement>("#slotTitle");
  if (title) title.textContent = t("web.slot.title");
  const label = view.root.querySelector<HTMLElement>(".slot-box .game-stat-label");
  if (label) label.textContent = t("web.slot.balance");
  const close = view.root.querySelector<HTMLElement>(".game-close");
  if (close) {
    close.title = t("web.slot.close");
    close.setAttribute("aria-label", t("web.slot.close"));
  }
  const betLabel = view.root.querySelector<HTMLElement>(".slot-bet-label");
  if (betLabel) betLabel.textContent = t("web.slot.bet");
  view.lever.title = t("web.slot.lever");
  view.lever.setAttribute("aria-label", t("web.slot.lever"));
  view.less.setAttribute("aria-label", t("web.slot.bet_less"));
  view.more.setAttribute("aria-label", t("web.slot.bet_more"));
  view.spin.textContent = t("web.slot.spin");
  view.refill.textContent = t("web.slot.refill");
  view.canvas.setAttribute("aria-label", t("web.slot.title"));
  for (const id of SYMBOLS) {
    const name = view.root.querySelector<HTMLElement>(`.pay-${id} + .slot-pay-name`);
    if (name) name.textContent = t(`web.slot.sym.${id}`);
  }
}
