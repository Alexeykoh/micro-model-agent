/**
 * Точка входа `mma web`: bootstrap, старт браузерного UI, жизнь процесса до
 * SIGINT/SIGTERM, затем чистое завершение.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrap } from "../core/bootstrap";
import { agentsMdPaths } from "../core/bootstrap";
import { getDefaultChannel } from "../output";
import { t } from "../i18n/index";
import { pc } from "../ui/colors";
import { startWebUi } from "../modules/webui/module";
import { broadcast, generateWebToken, type WebUiState } from "../modules/webui/state";
import { pushState } from "../modules/webui/session/session-status";
import { tryOpenBrowser } from "../modules/webui/server";
import { globalMmaDir } from "../config/paths";
import { MMA_ENV } from "../config/env";
import { createUpdater, busLogger, type UpdaterModule } from "../modules/updater/index";
import { RemoteHost } from "../modules/daemon/remote-host";
import { readDaemonToken } from "../modules/daemon/protocol";
import { startWebDaemon } from "../modules/webui/daemon-module";
import type { AppConfig } from "../config/types";

/** Опции `mma web`: порт, хост, токен, suppress автооткрытия, проект. */
export interface WebCommandOptions {
  port?: number;
  host?: string;
  token?: string;
  noOpen?: boolean;
  /** Режим адаптера: URL запущенного демона. */
  daemonUrl?: string;
  projectDir?: string;
  noAgentsMd?: boolean;
}

/**
 * Парсит и валидирует флаг `--port`. `undefined`/пусто → `undefined` (рандомный
 * порт). Нечисловые и вне диапазона бросают throw, а не молча откатываются на
 * рандом: `--port abc` не должен маскироваться под рабочий bind.
 */
export function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(t("cli.web_invalid_port", { port: raw }));
  }
  return n;
}

/**
 * Аргументы bootstrap для `runWeb`. Вынесены, чтобы форвардинг CLI-флагов
 * (особенно `--no-agents-md`) был юнит-тестируем без подъёма настоящего агента:
 * Bun-моки модулей процесс-глобальны, спай на `bootstrap` потёк бы.
 */
export function webBootstrapArgs(
  opts: WebCommandOptions,
): [undefined, string | undefined, boolean | undefined, true] {
  return [undefined, opts.projectDir, opts.noAgentsMd, true];
}

/**
 * Стартует апдейтер для веб-режима.
 *
 * Раньше веб его не запускал вовсе: `exitOnComplete=true` выключал апдейтер
 * целиком, и переключатели `updater.*` в панели настроек были мёртвыми. Флаг
 * существует ради владения stdin, а апдейтер в stdin не лезет (fetch + execFile),
 * поэтому связь была ложной. Теперь апдейтер работает в обоих режимах, а веб
 * получает факт апдейта через SSE-событие `update`.
 *
 * Проверка fire-and-forget: `createUpdater` возвращается сразу, бинд сервера
 * не ждёт npm-реестр. `latest` кладём ещё и в снапшот — по правилу
 * event-sourced state постоянный факт едет в `state`, а не отдельным типом;
 * событие `update` нужно маскоту для реакции в момент обнаружения.
 */
function startWebUpdater(config: AppConfig, state: WebUiState): UpdaterModule | undefined {
  const note = (current: string, latest?: string): void => {
    state.updateAvailable = latest ? { current, latest } : undefined;
    pushState(state);
  };
  return createUpdater({
    config: config.updater,
    entryPath: fileURLToPath(import.meta.url),
    // Печатаем уведомления и в терминал (а не только в SSE-чип): `mma web`
    // раньше молчал об апдейте в консоли, где его и ждут.
    logger: busLogger(),
    ...(state.logger ? { silent: state.logger } : {}),
    onNotice: (notice) => {
      broadcast({ type: "update", ts: Date.now(), ...notice }, state);
      if (notice.phase === "available" && notice.latest) {
        note(notice.current, notice.latest);
      } else if (notice.phase === "installed") {
        // Установлено — чип «доступно обновление» больше не про то; версия
        // сменится только на следующем старте процесса.
        note(notice.current);
      }
      // `installing` — чип не трогаем; `failed` — обновление всё ещё доступно.
    },
  });
}

/** URL веб-UI с токеном: одноразовый вход — сервер отдаёт cookie и 302 без токена. */
export function urlWithToken(url: string, token: string | null): string {
  if (!token) return url;
  const target = new URL(url);
  target.searchParams.set("token", token);
  return target.toString();
}

/** Адаптер `web --daemon`: статика + прокси `/api/*`, без локального рантайма. */
async function runWebDaemon(opts: WebCommandOptions): Promise<void> {
  const host = new RemoteHost({ baseUrl: opts.daemonUrl!, token: opts.token ?? readDaemonToken() });
  // Веб-токен не путаем с токеном демона: без явного флага — случайный.
  const webToken = opts.token ?? generateWebToken();
  const web = await startWebDaemon({
    daemon: host,
    ...(opts.host ? { host: opts.host } : {}),
    token: webToken,
  });
  const url = urlWithToken(await web.url, web.state.token);
  getDefaultChannel().writeLine(t("cli.web_daemon_started", { url, daemon: opts.daemonUrl! }));
  if (web.state.token) getDefaultChannel().writeLine(t("cli.web_token_once"));
  if (!opts.noOpen) tryOpenBrowser(url);
  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      web.stop();
      resolve();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

/** Запуск веб-режима: bootstrap → старт UI → ожидание SIGINT/SIGTERM. */
export async function runWeb(opts: WebCommandOptions): Promise<void> {
  // Транспорт читает их на старте (server/state): у порта нет поля конфига,
  // так что CLI-флаг маппится на env, которую сервер уже уважает.
  if (opts.port !== undefined) process.env[MMA_ENV.WEBUI_PORT] = String(opts.port);
  if (opts.host) process.env[MMA_ENV.WEBUI_HOST] = opts.host;
  if (opts.token) process.env[MMA_ENV.WEBUI_TOKEN] = opts.token;
  // Без явного токена loopback-биндинг больше не tokenless: генерируем
  // случайный и отдаём его браузеру в URL (defense-in-depth к Host allowlist).
  if (!process.env[MMA_ENV.WEBUI_TOKEN]) process.env[MMA_ENV.WEBUI_TOKEN] = generateWebToken();
  if (opts.noOpen) process.env[MMA_ENV.WEBUI_OPEN] = "0";

  if (opts.daemonUrl) {
    await runWebDaemon(opts);
    return;
  }

  const mmaDir = globalMmaDir();
  const { hasDomainFiles } = await import("../config/domains");
  const virgin = !existsSync(join(mmaDir, "config.json")) && !hasDomainFiles(mmaDir);

  // exitOnComplete=true: в веб-режиме интерактивный промпт stdin не владеет.
  const {
    agent,
    config,
    sessionManager,
    execModule,
    configDir,
    baseDir,
    noAgentsMd,
    indexerModule,
    lspModule,
    memoryStore,
    skillsModule,
    pluginManager,
    toolRegistry,
    toolCtx,
    contextProbe,
    contextProbeRef,
    spawnSessionRunner,
    logger,
  } = await bootstrap(...webBootstrapArgs(opts));

  if (virgin) {
    getDefaultChannel().writeLine(pc.yellow(`  ${t("cli.web_setup_required")}`), "stderr");
  }

  const web = await startWebUi({
    agent,
    config,
    sessionManager,
    execModule,
    memory: memoryStore,
    skills: skillsModule,
    plugins: pluginManager,
    toolRegistry,
    toolCtx,
    configDir,
    baseDir,
    agentsMd: {
      disabled: noAgentsMd,
      files: noAgentsMd ? [] : agentsMdPaths(baseDir, configDir).filter((p) => existsSync(p)),
    },
    reload: async () => {
      const { reloadSources } = await import("../core/sources-reload");
      const result = reloadSources({
        config,
        configDir,
        baseDir,
        noAgentsMd: noAgentsMd === true,
      });
      agent.reloadInstructions(result.instructions);
      return { files: result.files, instructions: result.instructions.length };
    },
    indexer: indexerModule,
    lsp: lspModule,
    contextProbe,
    contextProbeRef,
    host: opts.host,
    token: opts.token,
    setupRequired: virgin,
    logger,
    spawnRunner: spawnSessionRunner,
  });

  // Апдейтер стартует после UI: уведомления идут через `state`, который
  // `startWebUi` уже создал. Ни одного клиента в момент старта может не быть —
  // тогда апдейт уедет в снапшот и чип появится у следующего подключения.
  const updater = startWebUpdater(config, web.state);
  // Кнопка «Update» в web: серверная установка (в dev `install` — no-op из-за
  // `setInstallEnabled(false)`, поэтому кнопка честно вернёт ошибку).
  if (updater) web.state.updaterInstall = () => updater.installNow();

  const url = urlWithToken(await web.url, web.state.token);
  // Всегда показываем резолвленный workspace: shell-нарезка `-d` пути (пробелы,
  // хвостовой бэкслэш) может молча указать не туда, и эта строка — единственное
  // место, где веб-режим его репортит (зеркало баннера REPL).
  getDefaultChannel().writeLine(t("cli.web_started", { url, dir: baseDir }));
  if (web.state.token) getDefaultChannel().writeLine(t("cli.web_token_once"));
  if (!opts.noOpen) tryOpenBrowser(url);

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      updater?.stop();
      web.stop();
      agent.shutdown();
      resolve();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
