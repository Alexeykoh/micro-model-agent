// Pure DLP hit metadata + mapping onto the outgoing request snapshot.
// Shared by the mask renderer and the DLP details popup. Never carries
// originals or token ids (INV-DLP-1/T2/M1…M3).
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";

/** Позиционная находка редакции в безопасном для UI виде. */
export interface MaskHit {
  dataClass: string;
  kind: string;
  surface: string;
  messageIdx?: number;
  role?: string;
  tool?: string;
  field?: string;
  start: number;
  end: number;
  replacement: string;
  /** Видимый в снимке текст замены (без token id); старые записи не имеют. */
  outText?: string;
  preview?: string;
  /** Человеческая подпись места, если её нельзя собрать из surface/role. */
  where?: string;
}

/** Найденный в тексте диапазон маски. */
export interface MaskSpan {
  start: number;
  end: number;
  hit: MaskHit;
  key: string;
  text: string;
}

/** Маски, привязанные к целям снимка запроса. */
export interface RequestMasks {
  system: MaskSpan[];
  messages: MaskSpan[][];
  tools: Record<string, MaskSpan[]>;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Ключ находки — та же схема, что у `hitKey` в turn-journal. */
export function hitKey(hit: MaskHit): string {
  return [
    hit.dataClass,
    hit.kind,
    hit.surface,
    hit.messageIdx ?? "",
    hit.tool ?? "",
    hit.field ?? "",
    hit.start,
    hit.end,
  ].join("\0");
}

/** Разобрать находки из агрегата хода (старые записи могут не иметь `hits`). */
export function hitsOf(summary: Dict): MaskHit[] {
  if (!Array.isArray(summary.hits)) return [];
  return summary.hits
    .filter((x): x is Dict => !!x && typeof x === "object")
    .map((x) => ({
      dataClass: str(x.dataClass),
      kind: str(x.kind),
      surface: str(x.surface) || "message",
      messageIdx: typeof x.messageIdx === "number" ? x.messageIdx : undefined,
      role: typeof x.role === "string" ? x.role : undefined,
      tool: typeof x.tool === "string" ? x.tool : undefined,
      field: typeof x.field === "string" ? x.field : undefined,
      start: num(x.start),
      end: num(x.end),
      replacement: str(x.replacement),
      outText: typeof x.outText === "string" && x.outText ? x.outText : undefined,
      preview: typeof x.preview === "string" && x.preview ? x.preview : undefined,
      where: typeof x.where === "string" && x.where ? x.where : undefined,
    }))
    .filter((x) => x.dataClass && x.replacement);
}

/** `EgressHit.replacement`/`outText` → метка снимка (`<PATH:hex>` → `‹PATH›`). */
export function normalizeMaskText(text: string): string {
  return text.replace(/<\s*([A-Za-z][A-Za-z-]*)\s*:[^>]*>/g, "‹$1›");
}

/** Понятная подпись вида находки; неизвестный вид показываем как есть. */
export function kindLabel(dataClass: string, kind: string): string {
  const key = "web.dlp.kind." + kind;
  const label = t(key);
  if (label !== key) return label;
  if (kind.startsWith("env:")) return t("web.dlp.kind.env", { name: kind.slice(4) });
  return dataClass === "file-content" ? t("web.dlp.kind.file-content") : kind;
}

/** Публичный вид секрета; неизвестный вид показываем как есть. */
export function secretKindLabel(kind: string): string {
  const key = "web.dlp.secretKind." + kind;
  const label = t(key);
  return label === key ? kind : label;
}

export function classLabel(dataClass: string): string {
  // Значение ключа `….secret` само маскируется E2 (имя поля = secret-поле),
  // поэтому для класса секретов есть алиас с безопасным именем.
  if (dataClass === "secret") {
    const alias = t("web.dlp.class.hiddenSecret");
    if (alias !== "web.dlp.class.hiddenSecret") return alias;
  }
  const key = "web.dlp.class." + dataClass;
  const label = t(key);
  return label === key ? dataClass : label;
}

/** Подпись места: «сообщение 3 · user» / «тул write_file». */
export function hitWhere(hit: MaskHit): string {
  if (hit.where) return hit.where;
  if (hit.surface === "tool") {
    return t("web.dlp.hit_tool", { tool: hit.tool ?? t("web.dlp.hit_tool_unknown") });
  }
  const n = (hit.messageIdx ?? 0) + 1;
  return hit.role
    ? t("web.dlp.hit_message", { n, role: hit.role })
    : t("web.dlp.hit_message_roleless", { n });
}

/** Сравнить пути полей с учётом числовых сегментов (`content.2` < `content.10`). */
function compareField(a: string, b: string): number {
  const pa = a.split(".");
  const pb = b.split(".");
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
      if (nx !== ny) return nx - ny;
      continue;
    }
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function bySource(a: MaskHit, b: MaskHit): number {
  if ((a.messageIdx ?? 0) !== (b.messageIdx ?? 0)) return (a.messageIdx ?? 0) - (b.messageIdx ?? 0);
  const f = compareField(a.field ?? "", b.field ?? "");
  if (f !== 0) return f;
  return a.start - b.start || a.end - b.end;
}

/** Последовательный поиск масок в одном тексте (повторяющиеся маски разводятся порядком). */
function spansFor(text: string, list: MaskHit[]): MaskSpan[] {
  const spans: MaskSpan[] = [];
  let cursor = 0;
  const sorted = [...list].sort(bySource);
  for (const hit of sorted) {
    const candidate = normalizeMaskText(hit.outText || hit.replacement);
    if (!candidate) continue;
    const at = text.indexOf(candidate, cursor);
    if (at < 0) continue;
    spans.push({ start: at, end: at + candidate.length, hit, key: hitKey(hit), text: candidate });
    cursor = at + candidate.length;
  }
  return spans;
}

/**
 * Разложить находки по целям снимка: `system`, сообщения (без system, как в
 * снимке — индекс берётся по рангу исходного `messageIdx`) и `tools[].description`.
 */
export function mapRequestMasks(request: Dict, hits: MaskHit[]): RequestMasks {
  const systemHits: MaskHit[] = [];
  const byMsg = new Map<number, MaskHit[]>();
  const byTool = new Map<string, MaskHit[]>();
  for (const hit of hits) {
    if (hit.surface === "tool") {
      if (!hit.tool) continue;
      if (hit.field && hit.field !== "description") continue;
      const list = byTool.get(hit.tool) ?? [];
      list.push(hit);
      byTool.set(hit.tool, list);
    } else if (hit.role === "system") {
      systemHits.push(hit);
    } else if (typeof hit.messageIdx === "number") {
      const list = byMsg.get(hit.messageIdx) ?? [];
      list.push(hit);
      byMsg.set(hit.messageIdx, list);
    }
  }
  const rawMessages = Array.isArray(request.messages) ? request.messages : [];
  const messages: MaskSpan[][] = rawMessages.map(() => []);
  const indices = [...byMsg.keys()].sort((a, b) => a - b);
  indices.forEach((idx, rank) => {
    const raw = rawMessages[rank];
    if (!raw || typeof raw !== "object") return;
    const text = str((raw as Dict).text);
    const spans = spansFor(text, byMsg.get(idx) ?? []);
    if (spans.length) messages[rank] = spans;
  });
  const tools: Record<string, MaskSpan[]> = {};
  const rawTools = Array.isArray(request.tools) ? request.tools : [];
  for (const raw of rawTools) {
    if (!raw || typeof raw !== "object") continue;
    const tool = raw as Dict;
    const name = str(tool.name);
    const list = byTool.get(name);
    if (!name || !list) continue;
    const spans = spansFor(str(tool.description), list);
    if (spans.length) tools[name] = spans;
  }
  return { system: spansFor(str(request.system), systemHits), messages, tools };
}
