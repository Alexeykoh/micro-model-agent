/**
 * Сохранение полного текста обрезанной страницы в детерминированный артефакт.
 *
 * Имя файла строится только из хеша очищенного текста; каталог сессии — из
 * системного sessionId с жёсткой санитизацией. URL, заголовки и прочий текст
 * страницы в путь не попадают: страница — недоверенные данные (аудит §2.14).
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { globalMmaDir } from "../config/paths";

export interface WebPageStoreOptions {
  /** Короткий sha256-хеш очищенного текста (hex). */
  contentHash: string;
  /** ID сессии из контекста тула; санитизуется до безопасных символов. */
  sessionId?: string;
  /** Каталог-переопределение для тестов; без baseDir/abs-пути — globalMmaDir(). */
  dir?: string;
  /**
   * Рабочая папка сессии. Задана — файл пишется в `<baseDir>/tmp/web-pages/…`
   * и возвращается ОТНОСИТЕЛЬНЫЙ путь: DLP заменяет абсолютные пути на
   * `‹PATH›`, и модель не смогла бы дочитать такой артефакт.
   */
  baseDir?: string;
}

/**
 * Пишет артефакт и возвращает путь, пригодный для `read_file`.
 * `null` при ошибке записи: загрузка страницы fail-open, модель всё равно
 * получает превью, просто без исполнимой подсказки для дочтения.
 */
export function saveWebPage(text: string, opts: WebPageStoreOptions): string | null {
  const hash = opts.contentHash.replace(/[^0-9a-f]/gi, "").slice(0, 64);
  if (!hash) return null;
  const session =
    (opts.sessionId ?? "session").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "session";
  // configDir — фолбэк только когда нет ни baseDir, ни тестового dir: артефакт
  // переживает рестарт и не попадает под tmp-чистильщики; MMA_CONFIG_DIR уже
  // изолирует тесты и стенды.
  const root = opts.baseDir ?? opts.dir ?? globalMmaDir();
  const segments = opts.baseDir
    ? ["tmp", "web-pages", session]
    : ["web-pages", session];
  const dir = join(root, ...segments);
  const fullPath = join(dir, `${hash}.txt`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(fullPath, text, "utf-8");
    // Прямые слеши кроссплатформенно: safeResolvePath(ctx.baseDir, …) в
    // read_file резолвит такой путь, а DLP его не маскирует.
    return opts.baseDir ? `${segments.join("/")}/${hash}.txt` : fullPath;
  } catch {
    return null;
  }
}

/**
 * Дочитывает сохранённую страницу по ОТНОСИТЕЛЬному пути внутри `baseDir`.
 * Только для внутренних гейтов: путь и текст не идут в промпт/лог как путь.
 * Fail-open: отсутствующий/нечитаемый/выходящий за baseDir файл → null,
 * гейт продолжает с уже урезанным выводом тула (без ложного «проверено»).
 */
export function readWebPage(relativePath: string, baseDir: string): string | null {
  if (!relativePath || isAbsolute(relativePath)) return null;
  const root = resolve(baseDir);
  const abs = resolve(root, relativePath);
  if (abs !== root && !abs.startsWith(`${root}${sep}`)) return null;
  try {
    // realpath закрывает выход через симлинк внутри workspace.
    const realRoot = realpathSync(root);
    const realAbs = realpathSync(abs);
    if (realAbs !== realRoot && !realAbs.startsWith(`${realRoot}${sep}`)) return null;
    return readFileSync(realAbs, "utf-8");
  } catch {
    return null;
  }
}
