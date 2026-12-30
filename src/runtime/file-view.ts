// `GET /api/file?path=<p>` — read-only просмотр файлов для карточек чата («Open» — в новой вкладке,
// `&download=1` — тот же файл как attachment для кнопки скачивания).
//
// Безопасность (auth + same-origin — выше в server.ts):
// - путь резолвится от воркспейса агента и ОБЯЗАН остаться внутри (абсолютные
//   снаружи отвергаются);
// - симлинки (и Windows-джанкшены) резолвятся первыми, чтобы ссылка внутри
//   воркспейса не дотянулась до файла снаружи;
// - защищённые пути (`.git/`, `.env*`, ключи, credentials — см.
//   `matchProtectedPath`) отвергаются;
// - отдаются только обычные файлы до {@link MAX_FILE_VIEW_BYTES}, чтобы
//   мультигиговый лог не потёк в браузер.
//
// Ответы — как успехи, так и ошибки — `text/plain`: точка открывается прямо
// вкладкой браузера (JSON-тело рендерилось бы сырьём). Текст декодируется по
// BOM UTF-16 LE/BE или UTF-8; NUL-байты в других местах — бинарка, отказ.
// Одно ограничение: auth- и same-origin-отказы случаются выше в `server.ts`
// и остаются JSON — они достижимы лишь с missing/forged кукой, не из вьюера.
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { t } from "../i18n/index";
import { hiddenReason } from "../modules/security/data-policy/path-policy";
import {
  apiHiddenGlobs,
  isMissingFsError,
  type PathPolicyStore,
  resolveWorkspacePath,
} from "./workspace-fs";
import { decodeText } from "./text-decode";

/** Чтение ФС с тестовым швом: подмена позволяет проверить отказ без прав. */
export interface FileReadFs {
  stat(path: string): Promise<{ isFile(): boolean; size: number }>;
  readFile(path: string): Promise<Buffer>;
}

const defaultFileFs: FileReadFs = { stat, readFile };

/** Код ошибки ФС без пути: в журнал не должны попасть полные пути. */
function fsErrorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException | undefined)?.code ?? "unknown";
}

/** Кап просматриваемого файла; большие отвергаются, а не режутся. */
export const MAX_FILE_VIEW_BYTES = 512 * 1024;

/** Вьюер открывается вкладкой браузера — ошибки читаются текстом, не JSON. */
function sendTextError(
  res: ServerResponse,
  status: number,
  key: string,
  vars?: Record<string, string>,
): void {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(t(key, vars));
}

/** Декодирует текстовый буфер с учётом BOM UTF-16/UTF-8; NUL в других местах — бинарка. */
export { decodeText };

/** MIME для предпросмотра («Open»): безопасные растровые картинки, PDF и медиа
 * отдаются родным типом, чтобы вкладка их рисовала, а не показывала байты.
 * `.svg`/`.html` намеренно остаются `text/plain`: их исполнение в нашем
 * origin — XSS через модельно-записанный файл. */
export function mimeForView(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".bmp":
      return "image/bmp";
    case ".ico":
      return "image/x-icon";
    case ".pdf":
      return "application/pdf";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".ogg":
    case ".oga":
      return "audio/ogg";
    default:
      return "text/plain; charset=utf-8";
  }
}

/** Имя для `Content-Disposition`: без кавычек и переводов строк. */
export function safeFileName(absReal: string): string {
  const base = basename(absReal).replace(/["\r\n]/g, "_") || "file";
  return base;
}

/**
 * Обрабатывает `/api/file`. Возвращает `false` для чужих роутов, чтобы
 * вызывающий провалился к следующему хендлеру.
 */
export function handleFileApi(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  s: PathPolicyStore,
): boolean {
  if (reqUrl.pathname !== "/api/file" || req.method !== "GET") return false;
  void serveFileRequest(res, reqUrl, s);
  return true;
}

/** Общая выдача файла (web и host wire): путь, download, кэп просмотра. */
export function serveFileRequest(
  res: ServerResponse,
  reqUrl: URL,
  s: PathPolicyStore,
  fsImpl: FileReadFs = defaultFileFs,
): Promise<void> {
  const base = s.workspace;
  if (!base) {
    sendTextError(res, 503, "web.file.error.workspace_unavailable");
    return Promise.resolve();
  }
  const raw = reqUrl.searchParams.get("path") ?? "";
  if (!raw) {
    sendTextError(res, 400, "web.file.error.missing_path");
    return Promise.resolve();
  }

  const download = reqUrl.searchParams.get("download") === "1";
  return serveFile(res, base, raw, download, apiHiddenGlobs(s.config), s.logger, fsImpl);
}

/** Резолвит путь внутри воркспейса и отдаёт файл на просмотр или скачивание. */
async function serveFile(
  res: ServerResponse,
  base: string,
  raw: string,
  download: boolean,
  hiddenGlobs: readonly string[],
  logger: PathPolicyStore["logger"],
  fsImpl: FileReadFs,
): Promise<void> {
  const resolved = await resolveWorkspacePath(base, raw);
  if (!resolved.ok) {
    if (resolved.code === "outside_workspace") {
      sendTextError(res, 403, "web.file.error.outside_workspace");
    } else if (resolved.code === "protected_path") {
      sendTextError(res, 403, "web.file.error.protected_path");
    } else {
      sendTextError(res, 404, "web.file.error.not_found");
    }
    return;
  }
  const absReal = resolved.absReal;
  // Скрытый путь неотличим от несуществующего (INV-D6), по каноническому пути.
  if (hiddenReason(absReal, resolved.baseReal, hiddenGlobs)) {
    sendTextError(res, 404, "web.file.error.not_found");
    return;
  }

  try {
    const info = await fsImpl.stat(absReal);
    if (!info.isFile()) {
      sendTextError(res, 404, "web.file.error.not_found");
      return;
    }
    if (info.size > MAX_FILE_VIEW_BYTES) {
      sendTextError(res, 413, "web.file.error.too_large", {
        limit: String(MAX_FILE_VIEW_BYTES),
      });
      return;
    }
    const buf = await fsImpl.readFile(absReal);
    if (download) {
      serveDownload(res, absReal, buf);
      return;
    }
    servePreview(res, absReal, buf);
  } catch (err) {
    // «Нет файла» и «не прочитали» — разные исходы: второй отдаёт 500 и сигнал,
    // иначе битый диск/права выглядят как удалённый файл (INV-15).
    if (isMissingFsError(err)) {
      sendTextError(res, 404, "web.file.error.not_found");
      return;
    }
    const cause = `read failed (${fsErrorCode(err)})`;
    logger?.logSilent("warn", `webui.file.read: ${cause}`, {
      source: "module:webui",
      operation: "webui.file.read",
      kind: "failed",
      cause,
    });
    sendTextError(res, 500, "web.file.error.read_failed");
  }
}

/** Скачивание универсально для любого формата: сырые байты + attachment, браузер сохраняет файл вместо рендера. */
function serveDownload(res: ServerResponse, absReal: string, buf: Buffer): void {
  const name = safeFileName(absReal);
  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
  });
  // Текст отдаём строкой, чтобы E2-DLP (`filterResponse`) мог его отредактировать;
  // бинарь — сырыми байтами, как и раньше.
  const { text, binary } = decodeText(buf);
  res.end(binary ? buf : text);
}

/** Предпросмотр во вкладке: картинки/PDF/медиа — родным типом, остальное — декодированным текстом. */
function servePreview(res: ServerResponse, absReal: string, buf: Buffer): void {
  const mime = mimeForView(absReal);
  if (mime !== "text/plain; charset=utf-8") {
    // Родной рендер картинки/PDF/медиа во вкладке; декодировать нечего.
    res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
    res.end(buf);
    return;
  }
  const { text, binary } = decodeText(buf);
  if (binary) {
    sendTextError(res, 415, "web.file.error.binary_file");
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}
