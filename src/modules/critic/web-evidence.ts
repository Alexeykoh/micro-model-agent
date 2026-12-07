// Дочитывание сохранённых страниц web_fetch для evidence-пакета критика.
// Полный текст живёт только внутри пакета: наружу уходят ограниченные выдержки
// и результат grounding-проверки (бюджет критика не должен съесть всю страницу).
import { readWebPage } from "../../tools/web-page-store";
import { wrapUntrusted } from "../../tools/web-content";

/** Событие тула, которое может нести путь к сохранённой странице. */
export interface WebEventLike {
  tool: string;
  args?: Record<string, unknown>;
  output?: string;
  fullPath?: string;
}

/**
 * Обогащает вывод web_fetch полным текстом артефакта. Fail-open: нет baseDir,
 * пути или файл нечитаем — событие остаётся как есть (ложного «проверено» нет).
 * Полный текст оборачивается в рамку недоверенного контента: страница — данные.
 */
export function enrichWebEvents<T extends WebEventLike>(events: T[], baseDir?: string): T[] {
  if (!baseDir) return events;
  return events.map((ev) => {
    if (typeof ev.fullPath !== "string") return ev;
    const full = readWebPage(ev.fullPath, baseDir);
    if (!full) return ev;
    const url = typeof ev.args?.url === "string" ? ev.args.url : "saved-page";
    return { ...ev, output: `${ev.output ?? ""}\n${wrapUntrusted(url, full)}` };
  });
}

/**
 * Окно вокруг суммы в полном тексте страницы — чтобы цена из середины
 * сохранённой страницы попала в WEB FETCH EXCERPTS, а не только в corpus.
 * Допускает разделители разрядов ("10 499" для claims "10499").
 */
export function claimWindow(full: string, claim: string, radius = 100): string {
  const digits = claim.replace(/\D/g, "");
  if (!digits) return "";
  const pattern = digits.split("").join("[ \\u00A0\\u202F,.]*");
  // Границы цифр: `10499` не должен совпасть внутри `1104990`.
  const match = new RegExp(`(?<!\\d)${pattern}(?!\\d)`).exec(full);
  if (!match) return "";
  const start = Math.max(0, match.index - radius);
  const end = Math.min(full.length, match.index + match[0].length + radius);
  return full.slice(start, end).trim();
}

/** Выдержка: начало страницы + окна вокруг сумм из ответа, под кап бюджета. */
export function excerptWithClaims(
  full: string,
  head: string,
  claims: string[],
  cap: number,
): string {
  let text = head;
  for (const claim of claims) {
    const window = claimWindow(full, claim);
    if (window && !text.includes(window)) text = `${text} … ${window}`;
    if (text.length >= cap) break;
  }
  return text.slice(0, cap);
}
