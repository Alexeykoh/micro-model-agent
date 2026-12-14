/**
 * Шаги wiring раннера сессии: env-срез, сборка Agent-deps, подхват истории
 * и context.diff.
 *
 * Вынесено из `session-runner.ts` (правило #1: ≤300 строк/файл). Здесь —
 * вспомогательные шаги, а контракты и фабрика раннера остаются в
 * `session-runner.ts`.
 */
import { join } from "path";
import { Agent } from "../agent";
import type { AgentDeps } from "../agent";
import type { AppConfig, ReasoningStrategy } from "../../config/types";
import type { ContextProbeBox, ProviderProbesBox } from "../agent/deps";
import type { Logger } from "../../logger/app-logger";
import type { LLMProvider } from "../../llm/provider";
import type { ProviderManager } from "../../modules/providers/manager";
import type { ContextManager } from "../../core/context/manager";
import type { SessionManager } from "../../modules/session/index";
import { admissionDiagnosticSink } from "./tool-context";
import { ExecutionModule } from "../../modules/execution/module";
import { HallucinationDetector } from "../../core/hallucination/detector";
import type { ToolExecutor } from "../../tools/executor";
import type { ToolRegistry } from "../../tools/registry";
import type { PluginManager } from "../../modules/plugins/manager";
import type { DraftHost } from "../../modules/plugins/drafts";
import type { ToolContext } from "../../tools/types";
import type { PromptBlock } from "../types";
import type { MemoryStore } from "../../modules/memory/store";
import type { ModuleRegistry } from "../../modules/registry";
import type { ContextProbeResult } from "../../llm/model-loader";
import type { EnvironmentReport } from "../environment";
import { ContextLogger } from "../agent/context-log";
import { createSetThinkingTool } from "../../tools/set-thinking";
import { activeProviderEndpoint } from "../../modules/providers/manager";
import { applyProbedContext } from "./provider-phase";
import type { SilentLogger } from "./state";
import { registerOwnedTools } from "../module-host";

/**
 * Всё долгоживущее, нужное для спавна (снимок фаз bootstrap; мутабельное —
 * только через shared ссылки, как у main-агента).
 */
export interface SessionRunnerTemplate {
  config: AppConfig;
  configRef: { current: AppConfig };
  logger: Logger;
  baseDir: string;
  configDir: string;
  /** `--no-agents-md` — раннер не должен подгружать инструкции на ходу. */
  noAgentsMd?: boolean;
  /** Шаблон статичных промпт-блоков (раннер берёт копию). */
  promptBlocks: PromptBlock[];
  envReport: EnvironmentReport;
  lazyPromptBlocks: () => Promise<PromptBlock[]>;
  memoryStore: MemoryStore;
  moduleRegistry: ModuleRegistry;
  reasoningStrategy: ReasoningStrategy;
  contextProbePromise: Promise<ContextProbeResult | null>;
  /** Живой бокс context-probe: раннеры читают итог после свитча, а не снимок старта. */
  contextProbeRef: ContextProbeBox;
  /** Сжатый профиль пользователя (B14: пересборка статики при reconfigure). */
  profileCompressed?: string;
  /** Живой реестр main-агента (клон на спавн; question/approve уже внутри). */
  toolRegistry: ToolRegistry;
  /** Живой менеджер main-агента (инстансы плагинов переиспользуются). */
  pluginManager: PluginManager;
  /** Хост черновиков capabilities (общий: черновики — проектные, не сессионные). */
  draftHost?: DraftHost;
  /** Живой менеджер сессий (forkPinned поверх общего стора). */
  sessionManager: SessionManager;
  skillsModule: import("../../modules/skills/module").SkillsModule;
  indexerModule: { getSystemPromptBlock(): PromptBlock | null };
  /** Шаблон активных тегов (раннер берёт копию — enable_tools per-сессия). */
  activeToolTags: string[];
  /** Живой бокс проб провайдера (та же ссылка, что у main): capabilities +
   *  reasoning-проба — после свитча читается актуальное, а не снимок. */
  capabilitiesProbeRef: ProviderProbesBox;
  /** Был ли включён --context-log (раннер пишет свой context.diff). */
  contextLogEnabled: boolean;
}

/**
 * Провайдер-срез env-отчёта под ФАКТИЧЕСКИЙ конфиг раннера. Раннер наследует
 * `envReport` bootstrap (провайдер на старте процесса), из-за чего
 * `session_start.environment` показывал чужой model/contextWindow после смены
 * провайдера/модели. Перезаписываем только provider-срез из живого конфига.
 */
export function runnerEnvReport(base: EnvironmentReport, config: AppConfig): EnvironmentReport {
  if (!base.provider) return base;
  let baseUrl = base.provider.baseUrl;
  try {
    baseUrl = activeProviderEndpoint(config.provider).baseUrl || baseUrl;
  } catch {
    /* keep bootstrap baseUrl */
  }
  return {
    ...base,
    provider: {
      ...base.provider,
      model: config.model,
      baseUrl,
      contextWindow: config.contextWindow,
    },
  };
}

/** Входы сборки агента раннера (тот же состав deps, что у main). */
interface AssembleRunnerAgentInput {
  config: AppConfig;
  configRef: { current: AppConfig };
  llmProvider: LLMProvider;
  providerManager: ProviderManager;
  toolExecutor: ToolExecutor;
  runnerPlugins: PluginManager;
  contextManager: ContextManager;
  runnerDetector: HallucinationDetector;
  logger: Logger;
  baseDir: string;
  configDir: string;
  noAgentsMd?: boolean;
  runnerTags: string[];
  promptBlocks: PromptBlock[];
  envReport: EnvironmentReport;
  getDynamicPromptBlocks: () => PromptBlock[];
  lazyPromptBlocks: () => Promise<PromptBlock[]>;
  sessionManager: SessionManager;
  memoryStore: MemoryStore;
  moduleRegistry: ModuleRegistry;
  contextLogger: ContextLogger | undefined;
  reasoningStrategy: ReasoningStrategy;
  runnerExec: ExecutionModule;
  toolCtx: ToolContext;
  contextProbePromise: Promise<ContextProbeResult | null>;
  contextProbeRef: ContextProbeBox;
  registry: ToolRegistry;
  capabilitiesProbeRef: ProviderProbesBox;
  profileCompressed?: string;
}

/**
 * Собирает агента раннера тем же составом deps, что main (порядок 1:1
 * с agent-phase): late-проба контекста + set_thinking в СВОЙ реестр.
 */
export function assembleRunnerAgent(input: AssembleRunnerAgentInput): Agent {
  const {
    config,
    configRef,
    llmProvider,
    providerManager,
    toolExecutor,
    runnerPlugins,
    contextManager,
    runnerDetector,
    logger,
    baseDir,
    configDir,
    runnerTags,
    promptBlocks,
    envReport,
    getDynamicPromptBlocks,
    lazyPromptBlocks,
    sessionManager,
    memoryStore,
    moduleRegistry,
    contextLogger,
    reasoningStrategy,
    runnerExec,
    toolCtx,
    contextProbePromise,
    contextProbeRef,
    registry,
    capabilitiesProbeRef,
    profileCompressed,
  } = input;
  const agentDeps: AgentDeps = {
    config,
    configRef,
    llmProvider,
    getProviderName: () => providerManager.activeName,
    toolExecutor,
    pluginManager: runnerPlugins,
    contextManager,
    hallucinationDetector: runnerDetector,
    logger,
    baseDir,
    configDir,
    noAgentsMd: input.noAgentsMd === true,
    toolTags: runnerTags,
    promptBlocks: [...promptBlocks],
    envReport,
    getDynamicPromptBlocks,
    finalAudit: () => runnerExec.runFinalAudit(),
    prepareFinalAudit: () => runnerExec.prepareFinalAudit(),
    commitFinalAudit: (effects) => runnerExec.commitFinalAudit(effects),
    goalEvidence: () => {
      const sid = input.sessionManager.getActiveMeta()?.id;
      return sid ? runnerExec.goalEvidence(sid) : undefined;
    },
    lazyPromptBlocks,
    sessionManager,
    memoryStore,
    moduleRegistry,
    exitOnComplete: false,
    contextLogger,
    // Живая reasoning-проба из ОБЩЕГО бокса (INV-R2): после свитча провайдера
    // новый раннер читает актуальный вердикт, а не снимок bootstrap.
    reasoningProbe: () => capabilitiesProbeRef.reasoningProbe?.() ?? Promise.resolve(false),
    reasoningStrategy,
    capabilitiesProbeRef,
    contextProbeRef,
    planSummary: () => runnerExec.getPlanSummary(),
    planPendingSteps: () => runnerExec.getPlanPendingSteps(),
    toolCtx,
    onDiagnostic: admissionDiagnosticSink(sessionManager),
    // B14: тот же стартовый профиль, что у main (пересборка статики).
    profileCompressed,
  };
  const agent = new Agent(agentDeps);

  // Поздний резолв пробы (зеркало agent-phase): окно могло попасть в конфиг
  // после сборки провайдера. No-op, если значение то же или ход уже был.
  // При применении правим env-снимок раннера (session_start без до-пробного окна).
  void contextProbePromise
    .then(async (probe) => {
      if (!probe) return;
      const applied = await applyProbedContext(
        agent,
        config,
        probe,
        logger as SilentLogger,
        // Пин на сессию раннера: мета этой сессии должна получить реальное
        // окно, иначе сайдбар/`session show` показывают стартовое значение.
        sessionManager,
      );
      if (applied && envReport.provider) {
        envReport.provider.contextWindow = config.contextWindow;
        envReport.provider.model = config.model;
      }
    })
    .catch(() => {});

  // Тул set_thinking — на reasoningState СВОЕГО агента (main-версия из клона
  // выкинута выше; дубли в одном реестре запрещены).
  if (config.reasoning) {
    const setThinkingTool = createSetThinkingTool(
      agent.reasoningState,
      config.reasoning,
      () => agent.currentIteration,
    );
    registerOwnedTools(registry, [{ tool: setThinkingTool, owner: "core" }]);
  }
  return agent;
}

/** Подхват истории существующей сессии (зеркало REPL /resume), fail-open с warn. */
export function seedRunnerHistory(
  agent: Agent,
  sessionManager: SessionManager,
  sessionId: string,
  logger?: Logger,
): number {
  try {
    const activeId = sessionManager.getActiveMeta?.()?.id;
    const ids = [sessionId, activeId].filter((id): id is string => typeof id === "string");
    for (const id of ids) {
      const history = sessionManager.getHistory(id);
      if (history.length > 0) {
        agent.setContext(history);
        logger?.diagnostic?.("info", `resume: seeded ${history.length} messages for ${id}`);
        return history.length;
      }
    }
    logger?.diagnostic?.("info", `resume: no history for ${sessionId}`);
    return 0;
  } catch (err) {
    logger?.warn(`history seed failed for ${sessionId}: ${String((err as Error)?.message ?? err)}`);
    return 0;
  }
}

/**
 * Подхват истории активной сессии в главный Agent (bootstrap-путь, не web-runner).
 * Без него reload создаёт новый контекст: модель видит только новый запрос и
 * заново исследует задачу (ses_mxmul015: msgs=2 после перезагрузки).
 */
export function seedAgentHistory(
  agent: Agent,
  sessionManager: SessionManager,
  logger?: Logger,
): number {
  try {
    const activeId = sessionManager.getActiveMeta?.()?.id;
    if (!activeId) return 0;
    const history = sessionManager.getHistory(activeId);
    if (history.length === 0) {
      logger?.diagnostic?.("info", `resume: active ${activeId} has no history`);
      return 0;
    }
    agent.setContext(history);
    logger?.diagnostic?.("info", `resume: seeded ${history.length} messages for ${activeId}`);
    return history.length;
  } catch (err) {
    logger?.warn(`history seed failed: ${String((err as Error)?.message ?? err)}`);
    return 0;
  }
}

/** Входы создания context.diff раннера. */
interface RunnerContextLogInput {
  enabled: boolean;
  sessionManager: SessionManager;
  sessionId: string;
  config: AppConfig;
  logger: Logger;
}

/** Git-style лог контекста раннера (opt-in, рядом с файлами его сессии). */
export function createRunnerContextLogger(
  input: RunnerContextLogInput,
): ContextLogger | undefined {
  if (!input.enabled) return undefined;
  try {
    return new ContextLogger({
      path: join(input.sessionManager.getSessionDirectory(input.sessionId), "context.diff"),
      sessionId: input.sessionId,
      model: input.config.model,
      contextWindow: input.config.contextWindow,
      redact: input.config.contextLog?.redact !== false,
    });
  } catch (err) {
    input.logger.warn(
      `context-log init failed for ${input.sessionId}: ${String((err as Error)?.message ?? err)}`,
    );
    return undefined;
  }
}
