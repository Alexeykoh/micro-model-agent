// DOM shell for match-3: themed modal, canvas stage, score strip and controls.
// Drawing lives in scene.ts; the turn loop lives in index.ts.
import { el, icon } from "../../dom.js";
import { t } from "../../i18n.js";

export interface Match3View {
  root: HTMLDivElement;
  stage: HTMLDivElement;
  canvas: HTMLCanvasElement;
  score: HTMLElement;
  moves: HTMLElement;
  best: HTMLElement;
  status: HTMLElement;
  over: HTMLElement;
  overTitle: HTMLElement;
  overScore: HTMLElement;
  overScoreLabel: HTMLElement;
  restart: HTMLButtonElement;
  close: HTMLButtonElement;
}

export interface Match3Handlers {
  onClose: () => void;
  onRestart: () => void;
}

export function buildView(handlers: Match3Handlers): Match3View {
  const root = el("div", "game-overlay match3-overlay") as HTMLDivElement;
  root.hidden = true;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "match3Title");

  const box = el("div", "game-box match3-box");
  const top = el("div", "game-top");
  const title = el("span", "game-title", t("web.match3.title"));
  title.id = "match3Title";
  const close = el("button", "game-close") as HTMLButtonElement;
  close.type = "button";
  close.appendChild(icon("x"));
  close.title = t("web.match3.close");
  close.setAttribute("aria-label", t("web.match3.close"));
  close.addEventListener("click", handlers.onClose);
  top.append(title, close);

  const stage = el("div", "match3-stage") as HTMLDivElement;
  const canvas = document.createElement("canvas");
  canvas.className = "match3-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", t("web.match3.title"));
  stage.appendChild(canvas);

  const over = el("div", "match3-over") as HTMLDivElement;
  over.hidden = true;
  const overTitle = el("b", "match3-over-title", t("web.match3.over_title"));
  const overNote = el("span", "match3-over-note", t("web.match3.over"));
  const overScoreRow = el("span", "match3-over-score-row");
  const overScoreLabel = el("span", "match3-over-label", t("web.match3.score"));
  const overScore = el("b", "match3-over-score", "0");
  overScoreRow.append(overScoreLabel, overScore);
  over.append(overTitle, overNote, overScoreRow);
  stage.appendChild(over);

  const status = el("div", "match3-status");
  status.setAttribute("aria-live", "polite");
  status.textContent = t("web.match3.ready");

  const stats = el("div", "match3-stats");
  const stat = (label: string): HTMLElement => {
    const wrap = el("span", "match3-stat");
    wrap.appendChild(el("span", "match3-stat-label", t(label)));
    const value = el("b", null, "0");
    wrap.appendChild(value);
    stats.appendChild(wrap);
    return value;
  };
  const score = stat("web.match3.score");
  const moves = stat("web.match3.moves");
  const best = stat("web.match3.best");

  const controls = el("div", "match3-controls");
  const restart = el("button", "match3-restart") as HTMLButtonElement;
  restart.type = "button";
  restart.textContent = t("web.match3.restart");
  restart.addEventListener("click", handlers.onRestart);
  controls.appendChild(restart);

  box.append(top, stage, status, stats, controls);
  root.appendChild(box);
  root.addEventListener("click", (e: MouseEvent) => {
    if (e.target === root) handlers.onClose();
  });
  document.body.appendChild(root);
  return {
    root,
    stage,
    canvas,
    score,
    moves,
    best,
    status,
    over,
    overTitle,
    overScore,
    overScoreLabel,
    restart,
    close,
  };
}

export function paintMatch3(view: Match3View, score: number, moves: number, best: number): void {
  view.score.textContent = String(score);
  view.moves.textContent = String(moves);
  view.best.textContent = String(best);
  view.overScore.textContent = String(score);
}

/** Re-apply copy after a locale switch (the modal is built once). */
export function applyMatch3I18n(view: Match3View): void {
  const title = view.root.querySelector<HTMLElement>("#match3Title");
  if (title) title.textContent = t("web.match3.title");
  view.close.title = t("web.match3.close");
  view.close.setAttribute("aria-label", t("web.match3.close"));
  view.restart.textContent = t("web.match3.restart");
  view.canvas.setAttribute("aria-label", t("web.match3.title"));
  view.overTitle.textContent = t("web.match3.over_title");
  view.overScoreLabel.textContent = t("web.match3.score");
  const overNote = view.over.querySelector<HTMLElement>(".match3-over-note");
  if (overNote) overNote.textContent = t("web.match3.over");
  const labels = view.root.querySelectorAll<HTMLElement>(".match3-stat-label");
  const keys = ["web.match3.score", "web.match3.moves", "web.match3.best"];
  for (let i = 0; i < labels.length; i++) {
    const key = keys[i];
    if (key) labels[i]?.replaceChildren(document.createTextNode(t(key)));
  }
}
