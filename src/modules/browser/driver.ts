// Playwright-драйвер: запуск Chromium, навигация, снапшоты, выбор транспорта.
// `playwright` грузится динамически при первом запуске браузера: статический
// импорт становился top-level импортом bundle и стоил ~0.8–0.9 с на каждый старт.
import type { Browser, BrowserContext, Page, Route } from "playwright";
import type { ConsoleEntry, ConsoleType, NetworkErrorEntry, BrowserConfig } from "./types";
import type { NetworkSecurityConfig } from "../../config/types";
import { isBrowserRequestAllowed } from "./request-policy";
import { ConsoleBuffer } from "./console-buffer";
import type { StoredCookie } from "./cookie-store";
import type { BrowserDriver, LaunchConfig, BrowserLaunchOverrides } from "./driver-types";
import { MMA_ENV } from "../../config/env";
import { BROWSER_DIRECT_LAUNCH_TIMEOUT_MS as CANONICAL_DIRECT_LAUNCH_TIMEOUT_MS } from "../../config/timeouts";

export type { BrowserDriver, LaunchConfig, BrowserLaunchOverrides } from "./driver-types";

/** Таймаут прямого запуска Playwright до отката на node-мост. */
/** Публичный экспорт-алиас: то же значение из реестра. */
export const DIRECT_LAUNCH_TIMEOUT_MS = CANONICAL_DIRECT_LAUNCH_TIMEOUT_MS;

/** Оверрайды запуска из env (MMA_BROWSER_EXECUTABLE/MMA_BROWSER_CHANNEL). */
export function resolveBrowserLaunchOverrides(
  env: NodeJS.ProcessEnv = process.env,
): BrowserLaunchOverrides {
  const executablePath = env[MMA_ENV.BROWSER_EXECUTABLE]?.trim();
  const channel = env[MMA_ENV.BROWSER_CHANNEL]?.trim();
  const out: BrowserLaunchOverrides = {};
  if (executablePath) out.executablePath = executablePath;
  if (channel) out.channel = channel;
  return out;
}

/** Системные браузеры, если bundled-ревизия Chromium отсутствует. */
const SYSTEM_CHANNEL_FALLBACKS = ["chrome", "msedge"];

function isMissingBrowserError(err: unknown): boolean {
  return /Executable doesn't exist|is not found|looks like Playwright was just installed/i.test(
    String((err as { message?: string })?.message ?? err),
  );
}

/** Инжектируемый лаунчер — цепочка фолбэков тестируется без браузера. */
export type ChromiumLaunchFn = (opts: Record<string, unknown>) => Promise<Browser>;

/**
 * Запуск Chromium с фолбэком на системный Chrome/Edge, если bundled-ревизии
 * нет (CDN недоступен). Явный оверрайд всегда побеждает и подавляет фолбэк —
 * выбор пользователя должен падать громко.
 */
export async function launchChromiumWithFallback(
  launch: ChromiumLaunchFn,
  cfg: LaunchConfig,
  overrides: BrowserLaunchOverrides = {},
): Promise<Browser> {
  const base = { headless: cfg.headless, timeout: cfg.timeoutMs, ...overrides };
  try {
    return await launch(base);
  } catch (err) {
    const explicit = overrides.executablePath || overrides.channel;
    if (explicit || !isMissingBrowserError(err)) throw err;
    let lastErr: unknown = err;
    for (const channel of SYSTEM_CHANNEL_FALLBACKS) {
      try {
        return await launch({ ...base, channel });
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }
}

let chromiumLoader: Promise<typeof import("playwright").chromium> | null = null;

function loadChromium(): Promise<typeof import("playwright").chromium> {
  chromiumLoader ??= import("playwright").then((mod) => mod.chromium);
  return chromiumLoader;
}

async function launchChromium(cfg: LaunchConfig, overrides: BrowserLaunchOverrides): Promise<Browser> {
  const chromium = await loadChromium();
  return launchChromiumWithFallback(
    (opts) => chromium.launch(opts as Parameters<typeof chromium.launch>[0]),
    cfg,
    overrides,
  );
}

/** Драйвер поверх Playwright: страница, консоль, сетевые ошибки. */
export class PlaywrightDriver implements BrowserDriver {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private console = new ConsoleBuffer();
  private network: NetworkErrorEntry[] = [];
  private networkSecurity?: NetworkSecurityConfig;

  async launch(cfg: LaunchConfig): Promise<void> {
    if (this.browser) return;
    this.networkSecurity = cfg.networkSecurity;

    this.browser = await launchChromium(cfg, cfg.overrides ?? {});
    this.context = await this.browser.newContext({ viewport: cfg.viewport });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(cfg.timeoutMs);
    await this.installRequestGuard(cfg.networkSecurity);

    this.page.on("console", (msg) => this.console.add(msg.type() as ConsoleType, msg.text()));
    this.page.on("pageerror", (err) => this.console.add("pageerror", `Page error: ${err.message}`));
    this.page.on("requestfailed", (req) => {
      const failure = req.failure();
      this.network.push({
        method: req.method(),
        url: req.url(),
        error: failure?.errorText || "unknown",
      });
    });
  }

  async goto(url: string, timeoutMs: number): Promise<void> {
    this.requirePage();
    this.console.clear();
    this.network = [];
    await this.page!.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    // Финальный URL после редиректов — та же политика, что у стартового.
    const finalUrl = this.page!.url();
    const check = await isBrowserRequestAllowed(finalUrl, this.networkSecurity);
    if (!check.allowed) {
      throw new Error(`[SECURITY BLOCKED] navigation: ${check.reason ?? finalUrl}`);
    }
  }

  /**
   * Перехват ВСЕХ запросов страницы (редиректы, subresources, клики), а не
   * только стартового `goto`: публичный URL с 302 на `127.0.0.1` иначе
   * дотягивался до внутреннего сервиса.
   */
  private async installRequestGuard(networkSecurity?: NetworkSecurityConfig): Promise<void> {
    if (!networkSecurity?.enabled) return;
    await this.context!.route("**/*", async (route: Route) => {
      const request = route.request();
      const url = request.url();
      const check = await isBrowserRequestAllowed(url, networkSecurity);
      if (check.allowed) {
        await route.continue();
        return;
      }
      this.network.push({
        method: request.method(),
        url,
        error: `blocked by SSRF policy: ${check.reason ?? "not allowed"}`,
      });
      await route.abort("blockedbyclient");
    });
  }

  async evaluate(js: string): Promise<unknown> {
    return this.requirePage().evaluate(js);
  }

  async content(): Promise<string> {
    return this.requirePage().content();
  }

  async title(): Promise<string> {
    return this.requirePage().title();
  }

  url(): string {
    return this.page?.url() || "";
  }

  async waitForLoad(timeoutMs: number): Promise<void> {
    await this.requirePage()
      .waitForLoadState("domcontentloaded", { timeout: timeoutMs })
      .catch(() => {});
  }

  async screenshot(): Promise<Buffer> {
    return this.requirePage().screenshot({ type: "png", fullPage: false });
  }

  async cookies(): Promise<StoredCookie[]> {
    if (!this.context) return [];
    return this.context.cookies() as Promise<StoredCookie[]>;
  }

  async addCookies(cookies: StoredCookie[]): Promise<void> {
    if (!this.context || cookies.length === 0) return;
    await this.context.addCookies(cookies as Parameters<BrowserContext["addCookies"]>[0]);
  }

  async goBack(timeoutMs: number): Promise<void> {
    await this.requirePage()
      .goBack({ waitUntil: "domcontentloaded", timeout: timeoutMs })
      .catch(() => {});
  }

  async goForward(timeoutMs: number): Promise<void> {
    await this.requirePage()
      .goForward({ waitUntil: "domcontentloaded", timeout: timeoutMs })
      .catch(() => {});
  }

  resetEventLog(): void {
    this.console.clear();
    this.network = [];
  }

  getConsole(): ConsoleEntry[] {
    return this.console.getAll();
  }

  getNetworkErrors(): NetworkErrorEntry[] {
    return this.network.slice(-15);
  }

  async close(): Promise<void> {
    if (this.page) await this.page.close().catch(() => {});
    if (this.context) await this.context.close().catch(() => {});
    if (this.browser) await this.browser.close().catch(() => {});
    this.page = null;
    this.context = null;
    this.browser = null;
  }

  dispose(): void {
    this.close().catch(() => {});
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("No page open");
    return this.page;
  }
}

/** Создать драйвер: прямой Playwright, при неудаче — node-мост. */
export function createBrowserDriver(config: BrowserConfig): Promise<BrowserDriver> {
  const common: LaunchConfig = {
    headless: config.headless,
    viewport: { width: config.viewportWidth, height: config.viewportHeight },
    timeoutMs: config.navigationTimeout,
    overrides: resolveBrowserLaunchOverrides(),
    networkSecurity: config.networkSecurity,
  };

  return (async () => {
    // Транспорт pipe/websocket у Playwright сломан под Bun на части платформ
    // (см. oven-sh/bun#31105, #9911). Под Bun всегда идём через node-мост,
    // под Node сначала пробуем прямой путь.
    if (process.versions.bun) {
      return launchBridge(config, common);
    }

    const direct = new PlaywrightDriver();
    try {
      await direct.launch({ ...common, timeoutMs: DIRECT_LAUNCH_TIMEOUT_MS });
      return direct;
    } catch {
      direct.dispose();
    }

    return launchBridge(config, common);
  })();
}

async function launchBridge(config: BrowserConfig, common: LaunchConfig): Promise<BrowserDriver> {
  const { BridgeDriver } = await import("./bridge-client");
  const bridge = new BridgeDriver({ maxConsoleLineChars: config.maxConsoleLineChars });
  await bridge.launch(common);
  return bridge;
}
