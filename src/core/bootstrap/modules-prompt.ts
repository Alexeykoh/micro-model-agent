/**
 * Сборка промпт-блоков фазы 5 bootstrap.
 *
 * Вынесено из `modules-phase.ts` без изменения поведения: статичные блоки
 * (systemInfo + модули + AGENTS.md + plan-напоминание), стартовый dry-run
 * переполнения и динамические/ленивые блоки каждого хода.
 */
import { pluginCapabilitiesBlock } from "../../modules/plugins/capabilities-block";
import { estimateTokens } from "../../llm/token-counter";
import type { ExecutionModule } from "../../modules/execution/module";
import type { SessionModule } from "../../modules/session/index";
import type { ModuleHost } from "../module-host";
import type { PromptBlock } from "../types";
import { t } from "../../i18n/index";
import { assembleDynamicPromptBlocks } from "../prompt-assembler";
import { playbookPath } from "../context/notes-path";
import { getPlaybook } from "../context/playbook";
import { enabledExperimentalTools } from "../../tools/experimental";
import { selectToolsForLLM } from "../../tools/tool-selection";
import { dryRunOverflow, overflowHint } from "../prompt-overflow";
import { filterBlocksForTags } from "../prompt-builder";
import { resolveSystemBudget } from "../prompt-budget";
import { loadAgentsMdBlocks } from "./state";
import type { ModulesPhaseInput } from "./state";

/**
 * Статичные промпт-блоки: systemInfo + реестреые + AGENTS.md + plan-напоминание.
 * Заодно вешает onCompact и провайдер сводки плана (состояние — в замыканиях
 * менеджера контекста, порядок 1:1 с исходником).
 */
export function buildStaticPromptBlocks(
  input: ModulesPhaseInput,
  moduleHost: ModuleHost,
  execModule: ExecutionModule,
): PromptBlock[] {
  const { config, baseDir, dir, noAgentsMd, sessionManager, contextManager, systemInfoPrompt } =
    input;

  contextManager.onCompact = (summary) => {
    const meta = sessionManager.getActiveMeta();
    if (!meta || !config.session.autoSave) return;
    sessionManager.appendMessage({
      role: summary.role,
      content: summary.content,
      name: summary.name,
      timestamp: new Date().toISOString(),
    });
  };

  // Активный план (id, прогресс, текущий шаг) — в сводку компакции, чтобы 9B
  // модель не пересоздавала план с нуля сразу после неё (наблюдалось:
  // ses_msvuao0h — plan_e07pb2 (1/6) выкинут ради свежего plan_xzq9xe той же
  // итерацией, где старый план ещё был виден).
  contextManager.setPlanSummaryProvider(() => execModule.getPlanSummary());

  const agentsMdBlocks = loadAgentsMdBlocks(
    baseDir,
    dir,
    noAgentsMd === true,
    config.instructions?.sources ?? [],
    config.instructions?.fallback ?? "none",
  );

  return [
    systemInfoPrompt,
    ...moduleHost.collectPromptBlocks(["indexer", "session", "skills"]),
    ...agentsMdBlocks,
    // Статичное напоминание о плане: всегда в наличии, чтобы модель проверяла
    // активный план до создания нового (даже на первой итерации, до появления
    // <system-summary>).
    {
      source: "core",
      label: "plan reminder",
      content:
        "[Plan Reminder] Check <system-summary> for an active plan before creating a new one; " +
        "continue it if present. Plan tools are hidden by default — enable_tools core when needed.",
      priority: "high",
      essential: false,
      estimatedTokens: 50,
    },
  ];
}

/**
 * Синхронный аудит-набор первой сборки: динамика (`collectDynamicPromptBlocks` —
 * model/session/skills/map/capabilities/hidden через единый `assemble…`, INV-16)
 * плюс `onBuildPrompt` плагинов — тот же контент, что `prompt-phase.buildSystemPrompt`
 * возьмёт на первом ходу (без lazy-блока, overrides и hint — их на момент
 * dry-run ещё нет, см. `dryRunStartupOverflow`).
 */
export function buildStartupAuditBlocks(
  input: ModulesPhaseInput,
  sessionModule: SessionModule,
): PromptBlock[] {
  const blocks = collectDynamicPromptBlocks(input, sessionModule);
  const pluginContents = input.pluginManager.runOnBuildPrompt?.() ?? [];
  for (const content of pluginContents) {
    if (!content || content.trim() === "") continue;
    // B2-зазор: `buildSystemPrompt` считает эти блоки через
    // `llmProvider.countTokens`, здесь провайдера нет — estimateTokens.
    // Контент 1:1, учёт унифицируется следующим фиксом (B2).
    blocks.push({
      source: "plugin",
      label: "capabilities",
      content,
      priority: "low",
      essential: false,
      estimatedTokens: estimateTokens(content),
    });
  }
  return blocks;
}

/**
 * Запускает стартовый dry-run переполнения в правильный момент.
 *
 * При `contextAuto` окно ещё не измерено: проба провайдера резолвится фоном и
 * может поднять 32K до 1M. Считать бюджет до неё — значит показать ложное
 * «AGENTS.md будет обрезан» и подсказать лишний `mma context 65536`. Поэтому
 * предупреждение откладывается до пробы (fail-open: её отказ тоже запускает
 * проверку — тогда стартовое окно действительно актуально).
 */
export function scheduleStartupOverflow(
  input: ModulesPhaseInput,
  run: () => void,
): void {
  const probe = input.contextProbePromise;
  if (!probe || input.config.contextAuto === false) {
    run();
    return;
  }
  void probe.then(run, run);
}

/**
 * Стартовый dry-run переполнения (баннер, A3): тот же синхронный набор блоков,
 * что возьмёт первая сборка Agent (статика + динамика через
 * `collectDynamicPromptBlocks` + `onBuildPrompt` плагинов), наружу —
 * невместившиеся instructions/project-map. Agent сожмёт их перед первым
 * LLM-вызовом; варнинг говорит ПОЛЬЗОВАТЕЛЮ почему и как вернуть полный текст.
 *
 * Известный остаточный зазор: ленивый health-check (`lazyPromptBlocks`)
 * на момент dry-run ещё не резолвнут (фоновая проверка), в набор не входит —
 * первая сборка в `session-start` его добавит. Блок мал, переполнение через
 * него отслеживается вторым проходом `omittedBlocksNote`.
 */
export function dryRunStartupOverflow(
  input: ModulesPhaseInput,
  promptBlocks: PromptBlock[],
  sessionModule: SessionModule,
): void {
  const { config, logger, dir, activeToolTags } = input;
  const auditBlocks = buildStartupAuditBlocks(input, sessionModule);
  const systemBudget = resolveSystemBudget(config);
  // B12: тот же allowlist-aware гейт, что в первой сборке (иначе баннер
  // считал бы по другому набору, чем `buildSystemPrompt`).
  const visibleTags = input.toolRegistry.visibleTagsOf(activeToolTags, input.toolCtx.toolAllowlist);
  const dry = dryRunOverflow(filterBlocksForTags([...promptBlocks, ...auditBlocks], activeToolTags, visibleTags), systemBudget);
  if (dry.overflow.length === 0) return;
  const overflowTokens = dry.overflow.reduce((s, b) => s + b.estimatedTokens, 0);
  const needed = dry.includedTokens + overflowTokens;
  const hint = overflowHint(config, dir, needed);
  for (const b of dry.overflow) {
    // INV-17: называем владельца и блок (`indexer: project map`), а не только
    // класс по `kind`.
    const owner = b.source ? `${b.source}: ` : "";
    const name = b.label ?? (b.kind === "instructions" ? "AGENTS.md" : "project map");
    logger.warn(
      t("prompt.overflow.startup", {
        block: `${owner}${name}`,
        original: String(b.estimatedTokens),
        needed: String(needed),
        budget: String(systemBudget),
        hint,
      }),
    );
  }
}

/**
 * Динамические блоки (skills/сессия/карта/скрытые тулы) — собираются свежими
 * при каждом вызове. Мета сессии — здесь, а не при bootstrap: сессия создаётся
 * при bootstrap с messageCount 0, и статичный сбор всегда давал бы null.
 * Контент стабилен на сессию (без per-turn полей) ради prefix KV-кеша.
 */
export function collectDynamicPromptBlocks(
  input: ModulesPhaseInput,
  sessionModule: SessionModule,
): PromptBlock[] {
  const capabilitiesBlock = pluginCapabilitiesBlock({
    pluginManager: input.pluginManager,
    // Суженный набор (онбординг с allowlist'ом) не должен получать блок про
    // плагины: там `define_capability` модели всё равно недоступен.
    pluginsVisible: !input.toolCtx.toolAllowlist,
    // Рекламируем только реально callable-тулы: иначе capability одновременно
    // значится в [PLUGIN CAPABILITIES] и в LOCKED CATALOG.
    callableTools: new Set(
      selectToolsForLLM(input.toolRegistry, input.toolCtx, input.activeToolTags).map(
        (tool) => tool.name,
      ),
    ),
  });
  // B5: идентичность — из ЖИВОГО конфига (`toolCtx.config` — геттер поверх
  // configRef), а не из bootstrap-снимка `input.config`: reconfigure заменяет
  // объект конфига, замыкание на старом врало бы про модель до рестарта.
  const liveModel = input.toolCtx.config?.model ?? input.config.model;
  // Единый сборщик (INV-16): та же структура, что у раннера.
  return assembleDynamicPromptBlocks({
    model: liveModel,
    skillsModule: input.skillsModule,
    sessionModule,
    indexerModule: input.indexerModule,
    registry: input.toolRegistry,
    activeTags: input.activeToolTags,
    toolAllowlist: input.toolCtx.toolAllowlist,
    toolOverrides: input.toolCtx.toolOverrides,
    capabilitiesBlock: capabilitiesBlock ? { source: "plugins", ...capabilitiesBlock } : null,
    playbook: getPlaybook(
      playbookPath(input.baseDir, input.config.contextBudget?.notesPath),
    ),
    experimentalTools: enabledExperimentalTools(input.toolCtx.config),
  });
}

/** Ленивые блоки: фоновая стартовая проверка, мемоизированная первым вызовом. */
export function makeLazyPromptBlocks(
  startupCheckPromise: Promise<PromptBlock | null>,
): () => Promise<PromptBlock[]> {
  let startupCheckBlock: PromptBlock | null = null;
  return async (): Promise<PromptBlock[]> => {
    if (startupCheckBlock) return [startupCheckBlock];
    startupCheckBlock = (await startupCheckPromise) ?? null;
    return startupCheckBlock ? [startupCheckBlock] : [];
  };
}
