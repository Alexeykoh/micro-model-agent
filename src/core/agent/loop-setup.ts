/**
 * Настройка модулей одиночного цикла хода (`TurnCoordinator`, INV-23):
 * сборка `LoopState` и сервисов (компакция, трекинг токенов, батч тулов, гейты
 * hallucination/audit/critic) с их зависимостями. Вынесено из
 * `core/agent.ts`; сам цикл остаётся в координаторе.
 */
import type { AgentDeps } from "../agent";
import type { SessionLogger } from "../session-logger";
import { createLoopState, type LoopState } from "./loop-state";
import { resetTurnToolMemory } from "./failure-memory";
import { resetTurnFileOperations } from "../../tools/file-ops-budget";
import { effectiveSoftToolBudget, softToolBudgetCeiling } from "./tool-batch-budget";
import { RecoveryClient } from "../../modules/recovery/client";
import { createRecoveryGate } from "../../modules/recovery/gate";
import { CompactionService } from "./compaction";
import { TokenTracker } from "./token-tracker";
import { ReasoningEffortResolver } from "./reasoning-resolver";
import { ToolBatchExecutor } from "./tool-batch";
import { HallucinationGate } from "./hallucination-gate";
import { AuditGate } from "./audit-gate";
import { CriticGate } from "./critic-gate";
import type { CostTracker } from "../../modules/pricing/index";
import { CriticClient, CRITIC_DEGRADED_PREFIX } from "../../modules/critic/client";
import { summarizeOldTurns } from "../context/compaction-llm-summary";
import { restoreLoopState } from "../../modules/session/checkpoint";
import { join } from "path";
import { buildCriticProvider } from "../../modules/critic/provider";
import { CRITIC_READONLY_TOOLS } from "../../modules/critic/tools";
import { buildEvidencePack } from "../../modules/critic/evidence";
import { CRITIC_GATE_BUDGET_MS } from "../../config/timeouts";

/** Мутабельный вид `Agent`, которым владеет настройка петли. */
export interface LoopSetupHost {
  deps: AgentDeps;
  costTracker: CostTracker;
  getAbortSignal(): AbortSignal | undefined;
  isShutdownRequested(): boolean;
  setScope(): void;
  callerProvenance(): { provider: string; model: string };
}

/** Готовые модули цикла (единый контейнер состояния + сервисы). */
export interface LoopModules {
  state: LoopState;
  compactionService: CompactionService;
  tokenTracker: TokenTracker;
  reasoningResolver: ReasoningEffortResolver;
  toolBatch: ToolBatchExecutor;
  hallucinationGate: HallucinationGate;
  auditGate: AuditGate;
  criticGate: CriticGate;
}

/** Собирает состояние и модули цикла из зависимостей агента. */
export function createLoopModules(host: LoopSetupHost, slog: SessionLogger): LoopModules {
  const { deps } = host;
  const { config, toolExecutor, pluginManager, contextManager, hallucinationDetector, logger } =
    deps;

  // Бюджет файловых операций — на ход, а не на сессию (счётчик на ToolContext).
  resetTurnFileOperations(deps.toolCtx);

  // Единый контейнер состояния цикла — заменяет ~24 разрозненных `let`.
  const state = createLoopState(
    effectiveSoftToolBudget(config.maxToolIterations),
    softToolBudgetCeiling(config.maxToolIterations),
  );
  // Маркер начала захода для критика: события тулов прошлых run'ов в
  // evidence-пакеты этого захода не входят. Fallback на длину — для моков.
  state.criticHistoryMark =
    typeof contextManager.beginTurn === "function"
      ? contextManager.beginTurn()
      : contextManager.getActiveHistory().length;

  // Durable resume (checkpoint 2/4): повторный ход той же сессии стартует с
  // состояния прошлого круга (стрики/кулдауны/память вызовов), а не с нуля.
  // Fail-open: нет чекпоинта/битый/чужой threadId → пустое состояние.
  const activeMeta = deps.sessionManager?.getActiveMeta?.() ?? null;
  if (activeMeta?.id) {
    try {
      const loaded = deps.sessionManager?.loadCheckpoint?.(activeMeta.id) ?? null;
      if (loaded && loaded.threadId === activeMeta.threadId) {
        restoreLoopState(state, loaded);
      }
    } catch (err) {
      deps.onDiagnostic?.({
        source: "core",
        operation: "agent.checkpoint.load",
        kind: "failed",
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // disabledTools/счётчики падений — состояние хода, не сессии: после
  // restore checkpoint или reload новый ход начинает с чистым tool-set.
  resetTurnToolMemory(state);

  const llmProvider = deps.llmProvider;
  const compactionService = new CompactionService({
    contextManager,
    logger,
    slog,
    hallucinationDetector,
    llmSummarizer:
      llmProvider && deps.config.contextBudget?.compactionSummary === "llm"
        ? (text, focus) =>
            summarizeOldTurns({
              provider: llmProvider,
              text,
              cacheDir: join(deps.baseDir, ".mma/cache/compaction-summaries"),
              sessionId: deps.sessionManager?.getActiveMeta?.()?.id,
              ...(focus ? { focus } : {}),
              onDiagnostic: (cause) =>
                deps.onDiagnostic?.({
                  source: "core",
                  operation: "compaction.llm_summary",
                  kind: "failed",
                  cause,
                }),
            })
        : null,
  });
  const tokenTracker = new TokenTracker(
    host.costTracker,
    () => host.callerProvenance(),
    deps.onUsage,
  );
  const reasoningResolver = new ReasoningEffortResolver();
  // RCV-2/3: recovery-сабагент с компактным свежим промптом. Исполнение всегда
  // приходит из tool-batch через execute — здесь только запасной fail-open путь.
  // Тестовые дубли ToolExecutor не обязаны нести registry — fail-open с пустым
  // списком: сабагент просто не предложит вызов, ход продолжается как раньше.
  const registry = typeof toolExecutor.getRegistry === "function" ? toolExecutor.getRegistry() : undefined;
  const availableTools =
    registry && typeof registry.list === "function" ? registry.list() : [];
  const recovery = createRecoveryGate({
    client: new RecoveryClient(deps.llmProvider),
    availableTools,
    slog,
    logger,
    execute: async () => ({ success: false, output: "recovery execute unavailable" }),
  });
  const toolBatch = new ToolBatchExecutor({
    config,
    toolExecutor,
    pluginManager,
    contextManager,
    hallucinationDetector,
    compactionService,
    logger,
    sessionManager: deps.sessionManager,
    baseDir: deps.baseDir,
    memoryStore: deps.memoryStore,
    costTracker: host.costTracker,
    planSummary: deps.planSummary,
    planPendingSteps: deps.planPendingSteps,
    getAbortSignal: () => host.getAbortSignal(),
    isShutdownRequested: () => host.isShutdownRequested(),
    setScope: () => host.setScope(),
    recovery,
  });
  const hallucinationGate = new HallucinationGate(hallucinationDetector);
  const auditGate = new AuditGate(
    deps.finalAudit,
    deps.prepareFinalAudit && deps.commitFinalAudit
      ? { prepare: deps.prepareFinalAudit, commit: deps.commitFinalAudit }
      : undefined,
    deps.goalEvidence,
  );
  // Частичные/легаси конфиги могут не иметь домена `critic` — считаем выключенным.
  const criticConfig = {
    enabled: config.critic?.enabled ?? false,
    tools: config.critic?.tools ?? true,
    maxCalls: config.critic?.maxCalls ?? 4,
    maxRepairCycles: config.critic?.maxRepairCycles ?? 1,
    timeoutMs: config.critic?.timeoutMs ?? 60000,
    maxTokens: config.critic?.maxTokens ?? 2048,
  };
  const criticProvider = buildCriticProvider(config.critic, config, deps.llmProvider, {
    logger,
    getSessionId: () => deps.sessionManager?.getActiveMeta()?.id,
  });
  // Причина деградации живёт в клиенте («call_timeout», «обрезано по
  // maxTokens»); гейт видит только `null`. Снимаем её здесь, чтобы
  // `critic_error` в session.jsonl нёс РЕАЛЬНУЮ причину, а не «no verdict
  // returned» (INV-C4).
  let lastCriticDegradation: string | undefined;
  const criticClient = new CriticClient({
    provider: criticProvider,
    timeoutMs: criticConfig.timeoutMs,
    maxTokens: criticConfig.maxTokens,
    onDiagnostic: (m) => {
      logger.diagnostic("warn", m);
      if (m.startsWith(CRITIC_DEGRADED_PREFIX)) {
        lastCriticDegradation = m.slice(CRITIC_DEGRADED_PREFIX.length).trim();
      }
    },
  });
  const criticGate = new CriticGate({
    enabled: criticConfig.enabled,
    maxCalls: criticConfig.maxCalls,
    maxRepairCycles: criticConfig.maxRepairCycles,
    // Бюджет гейта: ответ уже доставлен, ждать проверку минутами нельзя (A15).
    budgetMs: CRITIC_GATE_BUDGET_MS,
    verify:
      deps.criticOverride?.verify ??
      (async (pack, signal, onStage) => {
        // Сброс перед КАЖДЫМ вызовом: причина должна относиться к этой проверке.
        lastCriticDegradation = undefined;
        return criticClient.verify(pack, signal, {
          onStage,
          // Read-only цикл: проверки бегут последовательно здесь (гейт await'ится
          // между пакетами тулов), через общий executor с read-only allowlist.
          runCheck:
            criticConfig.tools && deps.toolCtx
              ? async (tool, args, checkSignal) => {
                  const res = await toolExecutor.executeByName(
                    tool,
                    args,
                    {
                      ...deps.toolCtx!,
                      toolAllowlist: [...CRITIC_READONLY_TOOLS],
                    },
                    checkSignal,
                  );
                  return { ok: res.success, output: res.output ?? "" };
                }
              : undefined,
        });
      }),
    degradationReason: () => lastCriticDegradation,
    // S17: аудит (тесты/tsc) стартует, пока критик ждёт LLM. Вердикт аудита
    // применяется только после решения критика — в runFinalGates/forced final.
    onBeforeVerify: () => auditGate.start(),
    buildPack: (d) =>
      buildEvidencePack({
        task: d.task,
        planSummary: d.planSummary,
        configDir: deps.configDir,
        planPendingSteps: d.planPendingSteps,
        toolEvents: d.toolEvents,
        baseDir: deps.baseDir,
        answerText: d.answerText,
        memoryExcerpt: d.memoryExcerpt,
      }),
    signal: host.getAbortSignal(),
  });

  return {
    state,
    compactionService,
    tokenTracker,
    reasoningResolver,
    toolBatch,
    hallucinationGate,
    auditGate,
    criticGate,
  };
}
