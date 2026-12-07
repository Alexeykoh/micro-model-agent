/**
 * Сохранение полного текста обрезанной страницы в детерминированный артефакт.
 *
 * Имя файла строится только из хеша очищенного текста; каталог сессии — из
 * системного sessionId с жёсткой санитизацией. URL, заголовки и прочий текст
 * страницы в путь не попадают: страница — недоверенные данные (аудит §2.14).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { globalMmaDir } from "../config/paths";

export interface WebPageStoreOptions {
  /** Короткий sha256-хеш очищенного текста (hex). */
  contentHash: string;
  /** ID сессии из контекста тула; санитизуется до безопасных символов. */
  sessionId?: string;
  /** Каталог-переопределение для тестов; в проде — globalMmaDir(). */
  dir?: string;
}

/**
 * Пишет `<dir>/web-pages/<session>/<hash>.txt` и возвращает абсолютный путь.
 * `null` при ошибке записи: загрузка страницы fail-open, модель всё равно
 * получает превью, просто без исполнимой подсказки для дочтения.
 */
export function saveWebPage(text: string, opts: WebPageStoreOptions): string | null {
  const hash = opts.contentHash.replace(/[^0-9a-f]/gi, "").slice(0, 64);
  if (!hash) return null;
  const session =
    (opts.sessionId ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "session";
  // configDir, а не os.tmpdir(): артефакт переживает рестарт и не попадает под
  // tmp-чистильщики; MMA_CONFIG_DIR уже изолирует тесты и стенды.
  const dir = join(opts.dir ?? globalMmaDir(), "web-pages", session);
  const fullPath = join(dir, `${hash}.txt`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(fullPath, text, "utf-8");
    return fullPath;
  } catch {
    return null;
  }
}
