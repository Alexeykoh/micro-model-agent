// Предполёт браузера: установлен ли Chromium.
//
// Раньше отсутствие Chromium выглядело как «No page open» — модель и
// пользователь не понимали, что нужно доставить браузер (аудит §3.3).
import { existsSync, readFileSync, readdirSync, type Dirent } from "fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Команда установки Chromium, которую видит пользователь. */
export const CHROMIUM_INSTALL_CMD = "bunx playwright install chromium";

/** Кэш результата: проверка дорогая, а браузер за сессию ставится один раз. */
let cached: boolean | undefined;

/** Тестовый шов: подмена результата проверки. */
let override: boolean | undefined;

function browsersDir(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === "win32") {
    return join(homedir(), "AppData", "Local", "ms-playwright");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "ms-playwright");
  }
  return join(homedir(), ".cache", "ms-playwright");
}

function executableNames(): Set<string> {
  if (process.platform === "win32") return new Set(["chrome.exe"]);
  if (process.platform === "darwin") return new Set(["Chromium", "chrome", "headless_shell"]);
  return new Set(["chrome", "headless_shell", "chrome-headless-shell", "Chromium"]);
}

function findExecutable(dir: string, depth: number, names: Set<string>): string | undefined {
  if (depth > 3) return undefined;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isFile() && names.has(entry.name)) return full;
    if (entry.isDirectory()) {
      const found = findExecutable(full, depth + 1, names);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Путь к Chromium из текущей ревизии Playwright без импорта `playwright`:
 * читаем `playwright-core/browsers.json` (revision) и ищем бинарь в
 * `ms-playwright/chromium-<rev>` (импорт пакета стоил ~0.8 с на старте).
 */
function resolveChromiumExecutable(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const corePkg = req.resolve("playwright-core/package.json");
    const raw = JSON.parse(
      readFileSync(join(dirname(corePkg), "browsers.json"), "utf8"),
    ) as { browsers?: Array<{ name?: string; revision?: string }> };
    const revision = raw.browsers?.find((b) => b.name === "chromium")?.revision;
    if (!revision) return undefined;
    const dir = join(browsersDir(), `chromium-${revision}`);
    const rels =
      process.platform === "win32"
        ? ["chrome-win64/chrome.exe", "chrome-win/chrome.exe"]
        : process.platform === "darwin"
          ? [
              "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
              "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
              "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
            ]
          : ["chrome-linux64/chrome", "chrome-linux/chrome"];
    for (const rel of rels) {
      const candidate = join(dir, rel);
      if (existsSync(candidate)) return candidate;
    }
    return findExecutable(dir, 0, executableNames());
  } catch {
    return undefined;
  }
}

/** Путь к исполняемому файлу Chromium (Playwright знает свою папку браузеров). */
export async function chromiumExecutablePath(): Promise<string | undefined> {
  return resolveChromiumExecutable();
}

/**
 * Установлен ли Chromium. Ошибка (нет playwright, нет папки) — «не установлен».
 */
export async function isChromiumInstalled(): Promise<boolean> {
  if (override !== undefined) return override;
  if (cached !== undefined) return cached;
  const path = await chromiumExecutablePath();
  cached = Boolean(path) && existsSync(path as string);
  return cached;
}

/** Сброс кэша — для тестов. */
export function resetChromiumPreflight(): void {
  cached = undefined;
}

/**
 * Шов для тестов: подменяет результат проверки (как `agentFactory`/`criticOverride`
 * в ядре). `undefined` — снова реальная проверка.
 */
export function setChromiumInstalledOverride(value: boolean | undefined): void {
  override = value;
}

/** Chromium не установлен — действие объясняет, что доставить. */
export class BrowserUnavailableError extends Error {
  constructor() {
    super(
      `Browser unavailable: Chromium is not installed. Run \`${CHROMIUM_INSTALL_CMD}\` and try again.`,
    );
    this.name = "BrowserUnavailableError";
  }
}
