/**
 * Оркестрация одиночного цикла хода (`TurnCoordinator`, INV-23): `while` по
 * итерациям, связывающий пролог → LLM → батч/gейты → финализация. Каждая фаза
 * живёт в своём модуле; здесь — только цикл и передача сигналов.
 *
 * Вынесено из `core/agent.ts`; получает хосты фаз через `LoopRunCtx`.
 */
import type { AgentDeps } from "../agent";
import type { AgentResult, OnChunk, OnMeta, OnPhase, ToolEvent } from "../types";
import type { ToolDefinition } from "../../tools/types";
import type { SessionLogger } from "../session-logger";
import type { LoopState } from "./loop-state";
import type { TokenTracker } from "./token-tracker";
import { createLoopModules, type LoopSetupHost } from "./loop-setup";
import { runIterationPrologue, type IterationPrologueHost } from "./iteration-prologue";
import { runLlmPhase, type LlmPhaseHost } from "./loop-llm";
import { runToolBatchPhase, extendBudgetForPendingPlan, type BatchHost } from "./loop-batch";
import { runFinalGates, type GateTimings } from "./loop-gates";
import { buildLoopResult, type LoopResultHost } from "./loop-result";
import { createDraftSink } from "./draft-buffer";
import { runForcedFinal } from "./loop-final";
import { snapshotLoopState } from "../../modules/session/checkpoint";
import { getOtelAdapter } from "../../modules/otel/adapter";
import { costBudgetExceeded } from "./cost-budget";
import { accumulateToolTargets } from "./loop-nudges";
import { beginDestructiveScope } from "../../tools/destructive-scope";
import { beginQuestionTurn } from "../../tools/question-format";

/** Хосты фаз и доступ к мутабельному состоянию агента. */
export interface LoopRunCtx {
  deps: AgentDeps;
  setIteration(n: number): void;
  isShutdownRequested(): boolean;
  /** Гейт паузы на границе итераций (INV-P1, спека webui-pause-resume). */
  waitWhilePaused(): Promise<void>;
  /** Инъекция steering на границе итерации (INV-ST2). */
  drainSteered(): Promise<number>;
  loopSetupHost(): LoopSetupHost;
  iterationPrologueHost(): IterationPrologueHost;
  llmPhaseHost(): LlmPhaseHost;
  batchHost(): BatchHost;
  loopResultHost(): LoopResultHost;
  finalizeWithoutTools(
    state: LoopState,
    tokenTracker: TokenTracker,
    onChunk?: (chunk: string) => void,
    slog?: SessionLogger,
    record?: boolean,
  ): Promise<string>;
}

/** Прогоняет одиночный цикл хода (единственный путь исполнения, INV-22). */
export async function executeAgentLoop(
  ctx: LoopRunCtx,
  input: string,
  slog: SessionLogger,
  onChunk?: OnChunk,
  onMeta?: OnMeta,
  onTool?: (ev: ToolEvent) => void,
  onPhase?: OnPhase,
  onReasoning?: (reasoning: string) => void,
): Promise<AgentResult> {
  const { config, contextManager, logger } = ctx.deps;

  // Destructive-скоуп — per-turn: named-path берём из сообщения пользователя,
  // touched-пути агент накопит сам по ходу.
  beginDestructiveScope(ctx.deps.toolCtx, input);
  // Ответы на question — тоже per-turn: повтор вопроса в том же ходе не
  // переспрашивает пользователя, а новый ход начинает с чистого листа.
  beginQuestionTurn(ctx.deps.toolCtx);

  // Новый ход: условия директив харнесса обнулены (стрики — per-turn), поэтому
  // стоящие директивы прошлого хода снимаются. Внутри хода они переживают
  // компакцию (см. `ContextManager.standingDirectives`).
  contextManager.standingDirectives?.clear();

  // OTel workflow-span (P0, 1/2): связка thread/session; no-op при выключенности.
  const otel = getOtelAdapter();
  const activeMetaForOtel = ctx.deps.sessionManager?.getActiveMeta?.() ?? null;
  if (activeMetaForOtel) {
    otel.setThread(activeMetaForOtel.threadId, activeMetaForOtel.id);
  }
  const agentSpan = otel.startSpan("agent.run", {
    "gen_ai.system": "mma",
    "gen_ai.agent.name": "mma-agent",
  });
  let spanClosed = false;
  const finishSpan = async (result: AgentResult): Promise<AgentResult> => {
    if (!spanClosed) {
      spanClosed = true;
      await agentSpan.ended("ok", {});
    }
    return result;
  };

  try {
    // Модули цикла (состояние + сервисы) — единый контейнер (INV-23).
    const {
      state,
      compactionService,
      tokenTracker,
      reasoningResolver,
      toolBatch,
      hallucinationGate,
      auditGate,
      criticGate,
    } = createLoopModules(ctx.loopSetupHost(), slog);
    const draft = createDraftSink(onChunk, config.ui?.draftMode);
    const deferRecord = config.ui?.draftMode === "after-review";
    // В after-review отклонённый черновик не показывался, поэтому и плашка
    // «черновик отозван» была бы ложной. Progress-строки критика остаются.
    const gateMeta: OnMeta | undefined =
      deferRecord && onMeta
        ? (text, kind, info) => {
            if (kind === "retract") return;
            onMeta(text, kind, info);
          }
        : onMeta;

    // Всё, что харнесс вставляет модели в контекст (директивы, recovery-гайданс,
    // статус плана), пишется в журнал сессии событием `directive`: иначе при
    // разборе видно только действия агента, но не то, что ему было сказано.
    // `?.` — тестовые дубли ContextManager не обязаны реализовывать приёмник
    // журнала (см. tests/arch/double-honesty.test.ts); в проде класс свой.
    contextManager.setHarnessSink?.((text) =>
      slog.logDirective("system_summary", text, state.iteration),
    );

    while (state.iteration < config.maxToolIterations && !ctx.isShutdownRequested()) {
      // INV-P1: пауза разворачивается только здесь, на границе итераций —
      // LLM-стрим и батч тулов не разрезаются. После выхода из ожидания
      // перечитываем shutdown: стоп будит гейт (INV-P3), цикл обязан выйти.
      await ctx.waitWhilePaused();
      if (ctx.isShutdownRequested()) break;
      // Глобальный kill-switch (HITL): мгновенный стоп хода на границе
      // итерации (текущий LLM-вызов/батч доходят до конца).
      if (config.hitl?.killSwitch) {
        logger.diagnostic("warn", "hitl kill-switch: turn stopped");
        break;
      }
      if (ctx.deps.steer && ctx.deps.steerEvents) await ctx.drainSteered();
      state.iteration++;
      ctx.setIteration(state.iteration);
      contextManager.noteIteration();

      // Пролог итерации: тулы/бюджет, компакция, история, монитор префикса (INV-23).
      const { allToolsForBudget, boundedToolNames, history } = await runIterationPrologue(
        ctx.iterationPrologueHost(),
        { state, slog, input, onMeta, compactionService },
      );

      const llm = await runLlmPhase(ctx.llmPhaseHost(), {
        state,
        slog,
        input,
        history,
        allToolsForBudget: allToolsForBudget as ToolDefinition[],
        tokenTracker,
        reasoningResolver,
        onChunk,
        onDraftText: draft.onText,
        onMeta,
        onReasoning,
        onPhase,
      });
      if (llm.kind === "continue") {
        draft.discard();
        continue;
      }
      if (llm.kind === "break") {
        draft.discard();
        break;
      }
      if (llm.kind === "return") {
        draft.discard();
        return finishSpan(llm.result);
      }
      // Tool-call iteration: text is narration, not a final candidate, so show
      // it before the (potentially long) tool batch runs.
      if (llm.sawToolCall) draft.flush("narration");

      // Cost/LLM-gateway MVP: per-run бюджет. Превышение — форс-финал
      // (`stopReason=cost_budget` + critic), как для max_iters.
      const maxRunUsd = ctx.deps.config.cost?.maxRunUsd ?? 0;
      if (costBudgetExceeded(state.apiCostUsd, maxRunUsd)) {
        state.finalizeReason = "cost_budget";
        break;
      }
      const { textContent, reasoningContent, toolCalls, sawToolCall } = llm;

      const cycleNudges = sawToolCall ? accumulateToolTargets(state, toolCalls) : [];

      if (sawToolCall) {
        const outcome = await runToolBatchPhase(ctx.batchHost(), {
          state,
          toolCalls,
          boundedToolNames,
          textContent,
          reasoningContent,
          input,
          onTool,
          onMeta,
          slog,
          cycleNudges,
          toolBatch,
        });
        if (outcome === "break" && !extendBudgetForPendingPlan(state, ctx.deps.planPendingSteps?.().length ?? 0)) break;
        // Durable checkpoint (2/4): снимок на границе батча — краш между ходами
        // продолжает с того же состояния. Синхронная запись, fail-open.
        const activeMeta = ctx.deps.sessionManager?.getActiveMeta?.() ?? null;
        if (activeMeta?.id) {
          try {
            ctx.deps.sessionManager?.saveCheckpoint?.(
              activeMeta.id,
              snapshotLoopState(state, activeMeta.threadId),
            );
          } catch (err) {
            logger.diagnostic("warn", `checkpoint save failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        continue;
      }

      const timings: GateTimings = {};
      const gatesStarted = Date.now();
      const gates = await runFinalGates(ctx.deps, {
        state,
        textContent,
        reasoningContent,
        input,
        slog,
        onChunk,
        onMeta: gateMeta,
        hallucinationGate,
        criticGate,
        auditGate,
        timings,
        isShutdownRequested: () => ctx.isShutdownRequested(),
        draft,
        drainSteered: () => ctx.drainSteered(),
      });
      // Агрегат простоя хода в гейтах (A15): одна запись на проход — по ней видно,
      // где именно уходят секунды после уже доставленного ответа.
      slog.logGateTiming({
        iteration: state.iteration,
        total: Date.now() - gatesStarted,
        gates: timings,
      });
      if (gates.kind === "continue") continue;
      if (gates.kind === "break") break;
      if (gates.kind === "return") return finishSpan(gates.result);
      // gates.kind === "ok": гейты пройдены, продолжаем цикл.
    }

    if (
      state.finalizeReason ||
      (state.iteration >= config.maxToolIterations && !state.finalAnswerAccepted)
    ) {
      const reason = state.finalizeReason ?? "max_iters";
      const shutdown = await runForcedFinal({
        deps: ctx.deps,
        state,
        tokenTracker,
        slog,
        criticGate,
        auditGate,
        draft,
        gateMeta,
        input,
        reason,
        finalize: (onChunk) => ctx.finalizeWithoutTools(state, tokenTracker, onChunk, slog, false),
        isShutdownRequested: () => ctx.isShutdownRequested(),
      });
      if (shutdown) {
        return finishSpan(buildLoopResult(
          ctx.loopResultHost(),
          state,
          tokenTracker,
          state.iteration >= config.maxToolIterations && !state.finalAnswerAccepted,
        ));
      }
    }

    return finishSpan(buildLoopResult(
      ctx.loopResultHost(),
      state,
      tokenTracker,
      state.iteration >= config.maxToolIterations && !state.finalAnswerAccepted,
    ));
  } catch (err) {
    if (!spanClosed) {
      spanClosed = true;
      await agentSpan.ended("error", {
        "error.type": err instanceof Error ? err.name : "Error",
        "error.message": String((err as Error)?.message ?? err),
      });
    }
    throw err;
  }
}
