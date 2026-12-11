// Feed "update available" card for the empty state: version, install button and
// a dismiss ✕. Extracted from `feed/core.ts` (file-size rule 6).
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { createFace } from "../loader.js";
import { dismissUpdate, getInstallUi, type UpdateInfo } from "../update-state.js";
import { runInstall } from "../update-ui.js";

export function updateCard(upd: UpdateInfo): HTMLElement {
  const card = el("div", "upd-card");
  card.appendChild(createFace("load", "sm"));
  const body = el("div", "upd-body");
  body.appendChild(el("div", "upd-t", t("web.update.card_title", { latest: upd.latest })));
  body.appendChild(el("div", "upd-s", t("web.update.card_sub", { current: upd.current })));
  const ui = getInstallUi();
  const btn = el("button", "upd-btn", ui?.label ?? t("web.update.install"));
  btn.type = "button";
  btn.disabled = ui?.disabled ?? false;
  btn.addEventListener("click", () => void runInstall(btn));
  body.appendChild(btn);
  card.appendChild(body);
  const close = el("button", "upd-x", "✕");
  close.type = "button";
  close.title = t("web.update.dismiss");
  close.setAttribute("aria-label", t("web.update.dismiss"));
  close.addEventListener("click", () => {
    dismissUpdate();
    card.remove();
  });
  card.appendChild(close);
  return card;
}
