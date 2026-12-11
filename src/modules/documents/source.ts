/**
 * Источник документа по пути относительно `baseDir` (INV-D5): ленивое чтение
 * байтов по запросу обработчика. Байты читаются ровно один раз на разбор —
 * `registry.parse` (head) и обработчик делят один и тот же промис.
 */
import { Buffer } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { t } from "../../i18n/index";
import type { DocSource } from "./handler";

/** Потолок размера документа: больше — не документ, а образ/архив (64 MiB). */
export const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;

/** Тестовый оверрайд лимита байтов на файл. */
export interface FileSourceOptions {
  maxBytes?: number;
}

/**
 * `readFile` возвращает Node `Buffer` — подкласс `Uint8Array`, поэтому тип
 * `Uint8Array` его пропускает, а рантайм нет: pdfjs 6 отвергает `Buffer` явно
 * («Please provide binary data as `Uint8Array`»). Отдаём настоящий `Uint8Array` —
 * вид на те же байты без копии, `byteOffset`/`byteLength` сохраняются.
 */
function toByteView(bytes: Uint8Array): Uint8Array {
  if (!Buffer.isBuffer(bytes)) return bytes;
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Источник документа по пути относительно baseDir. */
export function fileSource(
  baseDir: string,
  raw: string,
  opts: FileSourceOptions = {},
): DocSource {
  const path = resolve(baseDir, raw);
  const maxBytes = opts.maxBytes ?? MAX_DOCUMENT_BYTES;
  let cached: Promise<Uint8Array> | undefined;
  const bytes = (): Promise<Uint8Array> => {
    cached ??= readCapped(path, raw, maxBytes);
    return cached;
  };
  return { path, display: raw, ext: extname(path).toLowerCase(), bytes };
}

/**
 * Читает файл с потолком. Размер проверяется до чтения (`stat` — не грузим
 * файл в память) и после (файл мог вырасти между `stat` и `readFile`).
 */
async function readCapped(path: string, raw: string, maxBytes: number): Promise<Uint8Array> {
  try {
    const st = await stat(path);
    if (st.size > maxBytes) throw tooLarge(raw, maxBytes);
    const view = toByteView(await readFile(path));
    if (view.byteLength > maxBytes) throw tooLarge(raw, maxBytes);
    return view;
  } catch (err) {
    if (err instanceof TooLargeError) throw err;
    throw new Error(readError(raw, err));
  }
}

/** Отдельный тип, чтобы `readCapped` не заворачивал лимит в «ошибку чтения». */
class TooLargeError extends Error {}

function tooLarge(raw: string, maxBytes: number): TooLargeError {
  return new TooLargeError(
    t("documents.file_too_large", {
      path: raw,
      limit: String(Math.max(1, Math.ceil(maxBytes / 1024 / 1024))),
    }),
  );
}

/** Дружелюбная причина чтения — с относительным путём, без абсолютного (INV-D5). */
function readError(raw: string, err: unknown): string {
  if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return t("documents.file_not_found", { path: raw });
  }
  return err instanceof Error ? err.message : String(err);
}
