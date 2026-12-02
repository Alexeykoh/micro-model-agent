/**
 * Фаза 3 bootstrap: workspace, окружение, индекс проекта, скиллы и тулы.
 *
 * Порядок 1:1 с исходником: резолв baseDir (громкий фол на несуществующем
 * `-d`) → отчёт окружения → построение индекса проекта → загрузка скиллов →
 * реестр тулов → менеджер плагинов → системный systemInfo-блок.
 */
import { join, resolve } from "path";
import { statSync } from "fs";
import { buildSystemInfo, resolvePromptProfile, isExplicitLargeProfile, LARGE_WINDOW_THRESHOLD } from "../system-prompt";
import { collectPromptFacts } from "../prompt-facts";
import { collectEnvironment, logEnvironment } from "../environment";
import type { EnvironmentReport } from "../environment";
import { IndexerModule, effectiveMapTokenBudget } from "../../modules/indexer/index";
import { DEFAULTS } from "../../config/defaults";
import { SkillsLoader, SkillsModule, SkillUsage, LARGE_CATALOG_LIMIT, resolveBuiltinSkillsDir } from "../../modules/skills/index";
import { ToolRegistry, registerAllTools } from "../../tools/index";
import { PluginManager } from "../../modules/plugins/manager";
import {
  createDraftHost,
  pendingDrafts,
  type DraftHostWithLoad,
} from "../../modules/plugins/draft-host";
import { setPluginGateApplier } from "../../config/registry";
import { estimateTokens } from "../../llm/token-counter";
import type { UserProfile } from "../../modules/user-profile/profile";
import { t } from "../../i18n/index";
import { homedir } from "os";
import type { AppConfig } from "../../config/types";
import type { Logger } from "../../logger/app-logger";
import type { DeferredBoot } from "./deferred-boot";
import type { PromptBlock } from "../types";
import { globalMmaDir, projectMmaDir } from "../../config/paths";

/**
 * Резолвит workspace агента. Несуществующий `-d` (классика: шелл режет по
 * пробелам, висячий бэкслэш экранирует кавычку) должен упасть ГРОМКО здесь —
 * иначе агент молча работает не в том каталоге и уверяет, что всё хорошо.
 */
export function resolveBaseDir(projectDir?: string): string {
  if (!projectDir) return process.cwd();
  const abs = resolve(projectDir);
  let isDir = false;
  try {
    isDir = statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new Error(
      `workspace directory does not exist: ${abs} (received ${JSON.stringify(projectDir)} — ` +
        `if the path contains spaces, quote it without a trailing backslash)`,
    );
  }
  return abs;
}

/** Итог фазы workspace: каталог, окружение, индекс, скиллы, тулы, system-блок. */
export interface WorkspacePhase {
  /** Резолвнутый workspace. */
  baseDir: string;
  /** Отчёт окружения (уже залогирован + варнинги выведены). */
  envReport: EnvironmentReport;
  /** Индексатор карты проекта (индекс уже построен). */
  indexerModule: IndexerModule;
  /** Модуль скиллов с бюджетом из конфига. */
  skillsModule: SkillsModule;
  /** Реестр тулов (все тулы зарегистрированы). */
  toolRegistry: ToolRegistry;
  /** Пустой менеджер плагинов (наполнение — в фазе модулей). */
  pluginManager: PluginManager;
  /**
   * Хост черновиков capabilities (`define_capability`). Одобренные черновики
   * проекта уже загружены, неодобренные — инертны (см. `modules/plugins/drafts.ts`).
   */
  draftHost: DraftHostWithLoad;
  /** Критичный systemInfo-блок для системного промпта. */
  systemInfoPrompt: PromptBlock;
}

/**
 * Готовит workspace, окружение, индекс, скиллы и реестр тулов.
 * @param config живой конфиг; @param logger настроенный логгер;
 * @param dir каталог конфига; @param projectDir запрошенный workspace (опционально);
 * @param profile загруженный профиль пользователя (из фазы провайдера);
 * @param explicitKeys dotted-ключи, явно заданные в конфиге/env.
 * @returns каталог, отчёт окружения, индекс, скиллы, реестр, system-блок.
 */
export async function setupWorkspacePhase(
  config: AppConfig,
  logger: Logger,
  dir: string,
  projectDir: string | undefined,
  profile: UserProfile,
  explicitKeys: ReadonlySet<string>,
  deferred?: DeferredBoot,
  editionSets?: import("../build/sets").EditionSets | null,
): Promise<WorkspacePhase> {
  const baseDir = resolveBaseDir(projectDir);

  // Кросс-девайс диагностика: полный отчёт окружения (ОС, рантайм, engines,
  // PATH-тулы, провайдер/ретраи, playwright) на каждый старт.
  const envReport = collectEnvironment({
    configDir: dir,
    baseDir,
    config,
    scanTools: process.env.NODE_ENV !== "test",
  });
  logEnvironment(envReport, logger);
  for (const warning of envReport.warnings) {
    logger.warn(warning);
  }

  const projectMapCacheDir = projectMmaDir(baseDir);
  // L2: бюджет карты масштабируется с окном (явный конфиг побеждает).
  const mapTokenBudget = effectiveMapTokenBudget(
    config.indexer?.mapTokenBudget,
    DEFAULTS.indexer.mapTokenBudget,
    config.contextWindow,
    LARGE_WINDOW_THRESHOLD,
    explicitKeys.has("indexer.mapTokenBudget"),
  );
  const indexerModule = new IndexerModule({
    baseDir,
    cacheDir: projectMapCacheDir,
    maxFiles: config.indexer?.maxFiles,
    respectGitignore: config.indexer?.respectGitignore,
    mapTokenBudget,
    promptMapMode: isExplicitLargeProfile(config) ? "full" : "stub",
    logger: logger.child("indexer"),
  });
  // Индекс уходит в фон (GC9TGK): обход большого workspace раньше блокировал
  // первый ответ UI на секунды. buildIndex идемпотентен (один buildPromise),
  // карта подтягивается лениво тулом `project_map` и хуком onSessionStart —
  // старт ничего не теряет, ждёт его только тот, кому он реально нужен.
  const startIndexBuild = (): Promise<void> => {
    logger.info(t("env.indexing"));
    return indexerModule.buildIndex().then(
      (index) => {
        if (index) {
          logger.info(t("env.indexed", { files: String(index.files.length) }));
        } else {
          logger.warn(t("env.indexing_failed", { error: "no index produced" }));
        }
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(t("env.indexing_failed", { error: msg }));
      },
    );
  };
  // Асинхронный старт: даже синхронная часть чтения кэша/сигнатуры дерева
  // не попадает в путь первого ответа (setImmediate — после текущего I/O).
  const indexBuild = new Promise<void>((resolve) => {
    setImmediate(() => resolve(startIndexBuild()));
  });
  deferred?.run("buildIndex", indexBuild, logger);

  const skillsLoader = new SkillsLoader();
  const builtinDir = resolveBuiltinSkillsDir(import.meta.dirname);
  const globalDir = join(homedir(), ".agents", "skills");
  const projectSkillsDir = join(projectMmaDir(baseDir), "skills");
  const availableSkills = skillsLoader.loadFromAllSources(builtinDir, globalDir, projectSkillsDir);

  // Динамический бюджет: при contextAuto проба модели приземляется фоном и
  // меняет config.contextWindow уже после сборки модуля (1M вместо стартовых
  // 32K). Функция читает актуальное окно на каждый load_skill — obsolete-значение
  // не блокирует загрузку второго скилла (например shadcn на hy4-flash-free).
  const skillsBudget = (): number => Math.floor(config.contextWindow * config.skills.budget);
  // Usage counters live in the global dir: the top-10 catalog survives restarts.
  const skillUsage = new SkillUsage(globalMmaDir());
  const skillsModule = new SkillsModule(
    availableSkills,
    skillsBudget,
    {
      builtinDir,
      globalDir,
      projectDir: projectSkillsDir,
    },
    skillUsage,
    // L2: каталог шире на больших окнах (модель держит выбор из 25 без потерь).
    config.contextWindow >= LARGE_WINDOW_THRESHOLD ? LARGE_CATALOG_LIMIT : undefined,
  );

  const toolRegistry = new ToolRegistry();
  registerAllTools(toolRegistry, skillsModule, {
    enableOnDemand: config.tools?.enableOnDemand,
    expertTags: Object.keys(config.experts ?? {}),
    // Ядровые тулы выбирает edition (W-BC2); без манифеста набора нет.
    ...(editionSets ? { tools: editionSets.tools } : {}),
  });

  const pluginManager = new PluginManager(logger.child("plugins"));
  // Живой вкл/выкл: `setConfigValue("plugins.disabled", …)` (REPL, CLI, веб) сам
  // дёргает менеджер через этот шов — иначе поверхности разъезжаются.
  setPluginGateApplier((names) => pluginManager.setDisabledAll(names));
  // Стартовый deny-list — до загрузки плагинов, иначе он не к чему примениться.
  pluginManager.setDisabledAll(config.plugins?.disabled ?? []);

  // Черновики capabilities: одобренные проектом — грузим сразу, неодобренные
  // лежат на диске инертно. Наличие неодобренных черновиков — это предупреждение
  // при старте, а не тихая загрузка кода: согласие даётся явно
  // (`mma plugins drafts approve` или вопрос в `define_capability`).
  const draftHost = createDraftHost({ baseDir, pluginManager, configRef: { current: config } });
  const pending = pendingDrafts(baseDir);
  if (pending.length > 0) {
    logger.warn(t("plugin.drafts_pending", { count: String(pending.length) }));
  }

  // SystemInfo собирается здесь из готового профиля (в исходнике — сразу
  // после создания pluginManager; сайд-эффектов чтения профиля тут уже нет).
  // Профиль промпта — классом по окну (L5); языки — топ индексатора (B6).
  const mapInfo = indexerModule.mapInfo();
  const languages = mapInfo.indexed ? (mapInfo.languages ?? []).map((l) => l.language) : [];
  const systemInfoContent = buildSystemInfo(
    config,
    baseDir,
    profile.compress(),
    collectPromptFacts({
      config,
      baseDir,
      configDir: dir,
      envReport,
      activeToolTags: config.tools?.defaultTags,
      languages,
    }),
    resolvePromptProfile(config.promptProfile, config),
  );
  const systemInfoPrompt: PromptBlock = {
    source: "core",
    label: "system",
    content: systemInfoContent,
    priority: "critical",
    essential: true,
    estimatedTokens: estimateTokens(systemInfoContent),
  };

  return {
    baseDir,
    envReport,
    indexerModule,
    skillsModule,
    toolRegistry,
    pluginManager,
    draftHost,
    systemInfoPrompt,
  };
}
