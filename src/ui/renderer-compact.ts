// Компактная лента тулов: group-head шага, ветки ├─/└─, обрезка путей (шов `renderer.ts`).
import { pc } from "./colors";
import { formatDuration } from "./theme";
import { t } from "../i18n/index";

/** Пути в шапках тулов режутся до 48 симв. */
export const COMPACT_PATH_MAX = 48;

/** Обрезка длинного пути: сохраняется хвост (`…/хвост`). */
export function truncateCompactPath(path: string, max: number = COMPACT_PATH_MAX): string {
  if (path.length <= max) return path;
  return `…${path.slice(-(max - 1))}`;
}

/** Шапка пачки одного шага: `── шаг N · K действий · Tms ──`. */
export function formatGroupHead(step: number, actions: number, elapsedMs: number): string {
  const body = t("ui.step_head", {
    step: String(step),
    count: String(actions),
    ms: formatDuration(elapsedMs),
  });
  return `${pc.dim("──")} ${pc.dim(body)} ${pc.dim("──")}`;
}

/** Ветка строки тула: `├─` — продолжение пачки, `└─` — одиночное действие. */
export function toolBranch(continues: boolean): string {
  return continues ? "├─" : "└─";
}
