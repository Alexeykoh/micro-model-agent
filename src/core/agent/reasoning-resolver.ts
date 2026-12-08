/** Резолвер уровня reasoning на итерацию: override → политика → фикс. */
import { evaluateReasoningPolicy } from "../../modules/reasoning/policy";
import type { PolicyState } from "../../modules/reasoning/policy";
import type { ReasoningConfig, ReasoningLevel, ReasoningStrategy } from "../../config/types";
import type { ReasoningState } from "../../tools/set-thinking";
import type { LoopState } from "./loop-state";
import { projectLevel } from "../../llm/request-body";
import { negotiateReasoningLevel } from "./reasoning-negotiation";

/** Откуда взят текущий уровень reasoning — для логирования и диагностики. */
export type ReasoningSource = "policy" | "agent_override" | "fixed" | "none";

/** Решение резолвера: уровень effort, стратегия, источник. */
export interface ReasoningDecision {
  /** Эффективный уровень effort. undefined = механизм не применяется. */
  level: ReasoningLevel | undefined;
  /** Стратегия выражения effort на данном провайдере. */
  strategy: ReasoningStrategy | undefined;
  /** Источник решения. */
  source: ReasoningSource;
}

/**
 * Резолвер уровня reasoning на итерацию.
 *
 * Приоритет (сохранён из agent.ts):
 * 1. Активный override от set_thinking (в окне overrideCooldown) — побеждает
 *    и auto-режим, и фиксированный.
 * 2. auto-режим + пройденный probe — политика (повышение на халлюцинации/
 *    отказе аудита/ошибке LLM, понижение на рутине и повторах, затухание).
 * 3. Фиксированный режим.
 *
 * ВАЖНО: сигналы политики (iter*) описывают события ПРЕДЫДУЩЕЙ итерации —
 * они выставляются на retry-путях перед `continue`, поэтому политика должна
 * оцениваться ДО их очистки (это делает вызывающий код через
 * clearIterationSignals сразу после resolve).
 */
export class ReasoningEffortResolver {
  /**
   * Вычисляет уровень reasoning на итерацию (override → политика → фикс).
   * @param deps состояние цикла, политика, конфиг, probe, стратегия.
   * @returns уровень, стратегия и источник решения.
   */
  resolve(deps: {
    state: LoopState;
    policyState: PolicyState;
    reasoningConfig: ReasoningConfig | undefined;
    reasoningStrategy: ReasoningStrategy | undefined;
    /** Объявленные эндпоинтом уровни — политика клампится на них (их именами). */
    reasoningLevels?: string[];
    /** Каталоговый дефолт, когда пользователь не задал baseline (INV-R12). */
    reasoningDefault?: string;
    reasoningState: ReasoningState;
  }): ReasoningDecision {
    const { state, reasoningConfig, reasoningState } = deps;
    let level: ReasoningLevel | undefined;
    const strategy = deps.reasoningStrategy;
    let source: ReasoningSource = "policy";

    // Декларация — авторитет (INV-R10): стратегия none означает «нет
    // механизма», всё остальное — поддержано без дополнительной пробы.
    if (strategy === "none") {
      return { level: undefined, strategy, source: "none" };
    }

    // Обрыв генерации ДО ответа: бюджета не хватило именно на рассуждения.
    // Повышать effort (как сделала бы политика на recoverableLlmError) — значит
    // гарантированно повторить обрыв. Здесь приоритет выше override и политики.
    if (state.iterForceNoReasoning) {
      return { level: "none", strategy, source: "agent_override" };
    }

    const overrideCooldown = reasoningConfig?.overrideCooldown ?? 0;
    const overrideAge = state.iteration - reasoningState.overrideIteration;
    const overrideActive =
      overrideCooldown > 0 &&
      reasoningState.overrideIteration >= 0 &&
      overrideAge > 0 &&
      overrideAge <= overrideCooldown;

    if (reasoningState.manual) {
      level = reasoningState.level;
      source = "agent_override";
    } else if (overrideActive) {
      level = reasoningState.level;
      source = "agent_override";
    } else if (reasoningConfig && reasoningConfig.mode === "auto") {
      const policyResult = evaluateReasoningPolicy(
        {
          hallucinationRetry: state.iterHallucinationRetry,
          auditRejection: state.iterAuditRejection,
          recoverableLlmError: state.iterRecoverableLlmError,
          planCreated: state.iterPlanCreated,
          consecutiveSuccesses: state.consecutiveToolSuccesses,
          isRepetitive: state.iterRepetitive,
          // Baseline — настроенный минимум (`min`, по умолчанию "low"),
          // чтобы конфиг без явного baseline не жёг "medium" на пустяках.
          // Политика всё равно повышает уровень по сигналам.
          baseline:
            reasoningConfig.baseline ??
            (deps.reasoningDefault as ReasoningLevel | undefined) ??
            reasoningConfig.min,
        },
        deps.policyState,
      );
      level = policyResult.level;
      source = "policy";
      // Кламп на объявленные сервером (их именами): канонический "high" на
      // llama.cpp (low/medium/xhigh) — это "xhigh", "low"/baseline — как есть.
      // Пустой список = granular-уровней нет — политику не применяем.
      const declared = deps.reasoningLevels;
      if (declared && declared.length > 0 && level) {
        level = projectLevel(level, declared) as ReasoningLevel;
      } else if (declared && declared.length === 0) {
        level = undefined;
      }
    } else if (reasoningConfig && reasoningConfig.mode !== "auto") {
      // LM-1: fixed-уровень согласуется с объявленным списком (INV-R12).
      const negotiated = negotiateReasoningLevel(
        reasoningConfig.mode,
        deps.reasoningLevels,
      );
      level = negotiated.level;
      source = "fixed";
    }

    return { level, strategy, source };
  }
}