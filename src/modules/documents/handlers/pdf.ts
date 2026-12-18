/**
 * PDF → `DocumentIR` (группа pdf, INV-D2/D5).
 *
 * Текстовый слой через `pdfjs-dist` (legacy build, без canvas). Оглавление берётся
 * из закладок документа (`getOutline()`, узлы `kind:"section"`, уровень из
 * вложенности); закладка с разрешённой страницей кладёт `heading`-блок в начало
 * страницы, поэтому `section:<title>` читает раздел. Если закладок нет — эвристика:
 * первая непустая строка страницы → блок-`heading` + узел outline, остальные
 * строки → `paragraph`. Разделы вне разобранного окна и закладки без страницы
 * в карту не попадают (карта = то, что реально читается). `meta.pages` —
 * число страниц, `meta.title` — display. «Почти скан» (текст лишь на малой доле
 * страниц или почти без символов) и полное отсутствие текста → `meta.degraded`
 * с причиной, без исключения (INV-D5); малоформированный PDF
 * бросает исключение наружу — это fail-open тула, а не деградация (INV-D5).
 * Окно страниц — `ParseContext.pageRange` (дочитывание хвоста) или первые
 * `MAX_PAGES`; `meta.pages` остаётся истинным, а `meta.degraded` честно сообщает
 * «показаны страницы X–Y из N» (INV-D5). Заголовки/закладки проходят `boundLine`
 * (INV-D4). Политику не реализует (INV-D6). Единственный импортёр `pdfjs-dist`
 * (INV-D8).
 *
 * `standardFontDataUrl` не задаётся осознанно: pdfjs логирует нефатальный warning
 * (стандартные шрифты не подгружаются), это влияет лишь на отрисовку глифов, не
 * на извлечение текста, поэтому предупреждение принято как безвредное.
 */
import { boundLine, boundText } from "../bound";
import { detectHead, type DocLimits, type DocSource, type DocumentHandler, type ParseContext } from "../handler";
import { emptyIR, type DocumentIR } from "../ir";

/** Верхняя граница числа обходимых страниц (INV-D5): дальше — честная деградация. */
export const MAX_PAGES = 200;

/** Доля страниц с текстом, ниже которой документ считается «почти сканом» (INV-D5). */
export const SCAN_TEXT_PAGE_RATIO = 0.5;

/** Минимум разобранных страниц для оценки «символов на страницу» (INV-D5). */
export const SCAN_MIN_PAGES = 3;

/** Среднее число символов на страницу, ниже которого текстовый слой почти пуст (INV-D5). */
export const SCAN_MIN_CHARS_PER_PAGE = 40;

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfJsLoader: Promise<PdfJsModule> | null = null;

/**
 * Ленивая загрузка pdfjs и fake-worker только при первом разборе PDF:
 * статические импорты тянули pdfjs-dist и `@napi-rs/canvas` (~0.4–0.7 с) в
 * bootstrap модуля documents, даже если PDF в сессии не читается.
 */
function loadPdfJs(): Promise<PdfJsModule> {
  pdfJsLoader ??= (async () => {
    const workerSpec = "pdfjs-dist/legacy/build/pdf.worker.mjs";
    const [pdf, worker] = await Promise.all([
      import("pdfjs-dist/legacy/build/pdf.mjs"),
      import(workerSpec) as Promise<{ WorkerMessageHandler: unknown }>,
    ]);
    // Fake-worker: иначе pdfjs динамически импортирует `pdf.worker.mjs` рядом с
    // основным файлом и это ломается в single-file сборке. Достаточно
    // WorkerMessageHandler в globalThis.pdfjsWorker — pdfjs читает его лениво
    // внутри `getDocument`, уже после этого присваивания.
    Object.assign(globalThis, {
      pdfjsWorker: { WorkerMessageHandler: worker.WorkerMessageHandler },
    });
    return pdf;
  })();
  return pdfJsLoader;
}

/** Тип документа pdfjs (выводим из `getDocument`, не импортируя тип напрямую). */
type PdfDocument = Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;
/** Элемент дерева закладок pdfjs. */
type OutlineItem = Awaited<ReturnType<PdfDocument["getOutline"]>>[number];

/**
 * Текст страницы из `getTextContent().items`: склейка `str`-ранов, `hasEOL`
 * добавляет перевод строки. Чужие элементы (marked content) пропускаются —
 * доступ к полям через `in`-сужение, без кастов.
 */
function pageText(items: readonly unknown[]): string {
  let out = "";
  for (const it of items) {
    if (typeof it !== "object" || it === null) continue;
    if ("str" in it && typeof it.str === "string") out += it.str;
    if ("hasEOL" in it && it.hasEOL === true) out += "\n";
  }
  return out;
}

/** Непустые (после trim) строки текста страницы. */
function pageLines(items: readonly unknown[]): string[] {
  return pageText(items)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** Закладка-раздел: заголовок, уровень и целевая страница (1-based; `null` — dest не разрешился). */
interface OutlineSection {
  title: string;
  level: number;
  page: number | null;
}

/** Страница назначения закладки: dest может быть именем или массивом `[ref, ...]` (pdfjs). */
async function destPage(doc: PdfDocument, dest: OutlineItem["dest"]): Promise<number | null> {
  try {
    const resolved = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    const ref = Array.isArray(resolved) ? resolved[0] : null;
    if (typeof ref === "number") return ref + 1;
    if (typeof ref === "object" && ref !== null) {
      return (await doc.getPageIndex(ref)) + 1;
    }
  } catch {
    // Внешняя/битая закладка не должна ронять разбор документа (INV-D5).
  }
  return null;
}

/**
 * Дерево закладок → outline (`kind:"section"`, уровень из вложенности, INV-D4) и
 * список разделов с целевыми страницами. Разделы позже встают heading-блоками
 * в последовательность IR, поэтому `section:<title>` читает их так же, как у
 * документов без закладок.
 */
async function pushOutline(
  doc: PdfDocument,
  nodes: OutlineItem[],
  level: number,
  ir: DocumentIR,
  sections: OutlineSection[],
  counter: { n: number },
  limits: DocLimits,
): Promise<void> {
  for (const node of nodes) {
    const raw = typeof node.title === "string" ? node.title : "";
    const title = boundLine(raw.trim() || `Section ${counter.n + 1}`, limits);
    const page = await destPage(doc, node.dest);
    ir.outline.push({
      id: `outline:${counter.n++}`,
      level,
      title,
      kind: "section",
      ...(page !== null ? { page } : {}),
    });
    sections.push({ title, level, page });
    if (Array.isArray(node.items) && node.items.length > 0) {
      await pushOutline(doc, node.items, level + 1, ir, sections, counter, limits);
    }
  }
}

/** Разделы по страницам (порядок закладок сохраняется внутри страницы). */
function sectionsByPage(sections: OutlineSection[]): Map<number, OutlineSection[]> {
  const byPage = new Map<number, OutlineSection[]>();
  for (const section of sections) {
    if (section.page === null) continue;
    const list = byPage.get(section.page);
    if (list) list.push(section);
    else byPage.set(section.page, [section]);
  }
  return byPage;
}

/** Итог по текстовому слою разобранных страниц. */
interface TextStats {
  /** Сколько страниц разобрано. */
  walked: number;
  /** На скольких из них есть текст. */
  withText: number;
  /** Суммарное число извлечённых символов. */
  chars: number;
}

/**
 * Честная деградация PDF (INV-D5): «почти скан» (текст лишь на малой доле
 * страниц или почти без символов) важнее cap'а страниц — иначе модель примет
 * картинки за содержимое. Пустой текстовый слой и нормальный документ тоже здесь.
 */
function degradedReason(
  stats: TextStats,
  totalPages: number,
  shown: { from: number; to: number },
): { reason: string } | undefined {
  if (stats.withText === 0) return { reason: "нет текстового слоя (скан?)" };
  const sparsePages = stats.withText / stats.walked < SCAN_TEXT_PAGE_RATIO;
  const sparseChars =
    stats.walked >= SCAN_MIN_PAGES && stats.chars / stats.walked < SCAN_MIN_CHARS_PER_PAGE;
  if (sparsePages) {
    return {
      reason: `почти нет текстового слоя: текст на ${stats.withText} из ${stats.walked} страниц (похоже на скан)`,
    };
  }
  if (sparseChars) {
    return {
      reason: `почти нет текстового слоя: ~${Math.round(stats.chars / stats.walked)} символов на страницу (похоже на скан)`,
    };
  }
  if (shown.from > 1 || shown.to < totalPages) {
    return { reason: `показаны страницы ${shown.from}–${shown.to} из ${totalPages}` };
  }
  return undefined;
}

/** Обработчик PDF (группа pdf). */
export const pdfHandler: DocumentHandler = {
  id: "pdf",
  group: "pdf",
  extensions: [".pdf"],
  mediaTypes: ["application/pdf"],
  detect: (h) => detectHead(h) === "pdf",
  async parse(ctx: ParseContext, source: DocSource): Promise<DocumentIR> {
    const bytes = await source.bytes();
    const ir = emptyIR("pdf", bytes.length);
    ir.meta.title = source.display;
    // Копия: pdfjs забирает (detach) переданный буфер — исходный `bytes` и его
    // length должны остаться валидными для вызывающей стороны. Заодно
    // нормализация типа: `new Uint8Array` всегда даёт обычный `Uint8Array`,
    // даже если источник отдал Node `Buffer` (pdfjs 6 его отвергает).
    const { getDocument } = await loadPdfJs();
    const task = getDocument({ data: new Uint8Array(bytes) });
    try {
      const doc = await task.promise;
      ir.meta.pages = doc.numPages;

      const total = doc.numPages;
      // Окно страниц: либо запрошенный диапазон (дочитывание хвоста), либо
      // первые MAX_PAGES. `outside` — запрос целиком за пределами документа.
      const requestedFrom = Math.max(1, ctx.pageRange?.from ?? 1);
      const requestedTo = Math.min(ctx.pageRange?.to ?? total, total);
      const outside = requestedFrom > total;
      const from = outside ? 1 : requestedFrom;
      const to = outside ? 0 : Math.min(requestedTo, from + MAX_PAGES - 1);

      const bookmark = await doc.getOutline();
      const hasOutline = Array.isArray(bookmark) && bookmark.length > 0;
      const sections: OutlineSection[] = [];
      if (hasOutline) {
        await pushOutline(doc, bookmark, 1, ir, sections, { n: 0 }, ctx.limits);
      }
      // Карта честна: разделы вне разобранного окна и закладки без страницы
      // остаются, только если их действительно можно прочитать.
      const readable = (s: OutlineSection): boolean =>
        s.page !== null && s.page >= from && s.page <= to;
      ir.outline = ir.outline.filter((_, i) => readable(sections[i]));
      const byPage = sectionsByPage(sections.filter(readable));

      const stats: TextStats = { walked: Math.max(0, to - from + 1), withText: 0, chars: 0 };
      for (let n = from; n <= to; n++) {
        // Раздел-закладка открывает страницу heading-блоком (даже если текста нет):
        // иначе `section:<title>` не находит раздел (INV-D4).
        for (const section of byPage.get(n) ?? []) {
          ir.blocks.push({ kind: "heading", level: section.level, text: section.title, page: n });
        }
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const lines = pageLines(content.items);
        if (lines.length === 0) continue; // пустая страница не даёт пустых блоков (INV-D5)
        const text = lines.join("\n");
        stats.withText += 1;
        stats.chars += text.length;
        if (hasOutline) {
          ir.blocks.push({ kind: "paragraph", text: boundText(text, ctx.limits), page: n });
        } else {
          const title = boundLine(lines[0], ctx.limits);
          ir.outline.push({ id: `page:${n}`, level: 1, title, kind: "section", page: n });
          ir.blocks.push({ kind: "heading", level: 1, text: title, page: n });
          const rest = lines.slice(1).join("\n");
          if (rest) ir.blocks.push({ kind: "paragraph", text: boundText(rest, ctx.limits), page: n });
        }
      }
      if (outside) {
        ir.meta.degraded = {
          reason: `страницы ${requestedFrom}–${requestedTo} вне документа (всего ${total})`,
        };
        return ir;
      }
      const degraded = degradedReason(stats, total, { from, to });
      if (degraded) ir.meta.degraded = degraded;
      return ir;
    } finally {
      await task.destroy();
    }
  },
};
