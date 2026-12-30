/** Состояние одного запуска агентного цикла: счётчики, бюджеты, сигналы.
 * Заменяет ~24 разрозненных `let`-переменных одним структурированным объектом.
 * Модули цикла получают этот объект и правят его поля.
 */
import type { PrefixDelta, PromptSnapshot } from "./prefix-monitor";
import type { CacheUsage } from "../../llm/cache-usage";
import type { ArtifactChurnState } from "./artifact-progress";
import type { StopReason, LlmCallSpeed } from "../types";

/**
 * Состояние одного запуска агентного цикла (executeSingleAgentLoop).
 *
 * Группы полей соответствуют ответственностям цикла.
 * - счётчики и итоговый текст;
 * - компакция;
 * - халлюцинации;
 * - тулы (подпись, последовательные/общие неудачи, память);
 * - токены (API и fallback-оценки);
 * - аудит;
 * - терминальные условия;
 * - per-итерационные сигналы для reasoning policy.
 *
 * Модули цикла (compaction, tool-batch, gates) получают этот объект и
 * правят его поля — так между ними не плодятся длинные списки параметров.
 */
export interface LoopState {
  /** Текущий номер итерации (счётчик цикла). */
  iteration: number;
  /** Последний ПРИНЯТЫЙ текст ответа — итоговый ответ при выходе из цикла. */
  lastText: string;
  /**
   * Фактический последний вывод модели (включая повторные ответы). Сравнение
   * повторов идёт именно с ним, а не с последним *принятым* текстом — иначе
   * замороженный принятый ответ заставляет каждый повтор выглядеть как деградация.
   */
  lastModelText: string;

  /**
   * Клоки компакции: по качеству, overflow, after-tool и ОБЩИЙ поперёк семейств (W4).
   */
  lastForcedCompactionIteration: number;
  lastOverflowCompactionIteration: number;
  lastPendingCompactionIteration: number;
  lastCompactionIteration: number;
  /** Лёгкий pre-check после тула выставил флаг — компакция на старте итерации. */
  pendingCompaction: boolean;
  /** Реактивная компакция (context-length error) уже применена в этом ходу. */
  reactiveCompactionUsed: boolean;

  /** Счётчик повторов при вердикте халлюцинации "retry". */
  hallucinationRetries: number;
  /** Счётчик перепроверок заявления об успехе (success-claim check). */
  claimCheckRetries: number;
  /** Счётчик перепроверок заявлений об артефактах (artifact-claim check). */
  artifactClaimRetries: number;
  /** Счётчик перепроверок неподтверждённого вывода (output-provenance check). */
  outputClaimRetries: number;
  /** Счётчик перепроверок веб-обоснования числовых утверждений (web-claim check). */
  webClaimRetries: number;
  /** Счётчик перепроверок «заявлено создание файла без write/edit» (file-creation check). */
  fileCreationRetries: number;

  /** Подпись последнего пакета тулов (имя + JSON аргументов) для детекции повторов. */
  lastToolSignature: string;
  /** Подряд идущие итерации, где хотя бы один тул вернул неудачу. */
  consecutiveToolFailures: number;
  /**
   * Итерация, на которой recovery-директива обновлялась последний раз.
   * Директива ставится один раз и обновляется не чаще, чем раз в
   * `RECOVERY_DIRECTIVE_REFRESH` итераций (иначе — спам на каждый батч).
   */
  lastRecoveryDirectiveIteration: number;
  /** Итерация последней записи правила в память об ошибках (троттлинг). */
  lastRecoveryMemoryRuleIteration: number;
  /**
   * Подряд идущие ПОЛНОСТЬЮ провальные пакеты тулов (каждый вызов — неудача
   * или tool-level блок; смешанные пакеты и успехи сбрасывают). Питает
   * honest-stop: директиву «остановись и ответь честно» и жёсткий стоп петли.
   */
  consecutiveFailedBatches: number;
  /** Honest-stop директива уже отправлена для текущего стрика (1 раз на стрик). */
  honestStopNudged: boolean;
  /**
   * Подряд идущие пакеты, где КАЖДЫЙ вызов дословно повторяет уже сделанный за
   * ход (канонический ключ). Питает duplicate-бюджет: директива «перестань
   * повторяться — ответь», затем жёсткий стоп. Широкая разведка новыми
   * файлами/паттернами прогрессирует — стрик не набирает.
   */
  consecutiveDuplicateBatches: number;
  /** Duplicate-директива уже отправлена для текущего стрика (1 раз). */
  duplicateNudged: boolean;
  /**
   * Подряд идущие пакеты, целиком состоящие из внешних веб-запросов
   * (web research). Питает одноразовую директиву «сведи к результату», когда
   * модель уходит в бесконечный веб-поиск без артефакта.
   */
  consecutiveResearchBatches: number;
  /** Директива «свести поиск к результату» уже отправлена (1 раз на стрик). */
  researchNudged: boolean;
  /**
   * Подряд идущие пакеты тулов, в которых ассистент не сказал пользователю ни
   * слова (пустой `content`). Ход без текста неотличим для пользователя от
   * зависания: в ses_mvpdchvi 98 шагов подряд прошли молча.
   */
  consecutiveSilentBatches: number;
  /** Директива «скажи, что делаешь» уже отправлена для текущей серии. */
  narrationNudged: boolean;
  /** Последние `STALL_WINDOW` пакетов: был ли в пакете отказ. */
  recentBatchFailures: boolean[];
  /** Сколько пакетов с отказом за ход (кумулятивно, не стрик). */
  failedBatchesTotal: number;
  /** Директива «смени подход» уже отправлена для текущего окна. */
  stallNudged: boolean;
  /**
   * Подряд идущие не-web батчи с результатом (после серии веб-поиска). Серия
   * research сбрасывается только после двух таких батчей (§1.4 аудита).
   */
  nonResearchBatchesWithResult: number;
  /** Канонические ключи всех вызовов за ход — вход duplicate-предиката. */
  seenToolCalls: Set<string>;
  /** Всего пакетов тулов за ход (кумулятивно, не стрик). */
  totalBatches: number;
  /** Пакетов, целиком повторяющих уже сделанные вызовы (кумулятивно). */
  duplicateBatches: number;
  /** Напрасные вызовы за ход: дубли + неудачи тулов (метрика в llm_usage). */
  wastefulToolCalls: number;
  /** Уникальные канонические ключи вызовов — кумулятивная метрика новизны. */
  novelToolKeys: Set<string>;
  /** Причина завершения без тулов; `max_iters` выводится в цикле, не здесь. */
  finalizeReason: Exclude<StopReason, "max_iters"> | null;
  /** Машиночитаемая причина остановки для результата/чата (после финала). */
  stopReason: StopReason | null;
  /** Подряд идущие успешные итерации с тулами — вход для reasoning policy. */
  consecutiveToolSuccesses: number;
  /**
   * `finish_reason` провайдера: при `length` финальный ответ помечается как
   * обрезанный по лимиту (truncated-answer.ts), а не выдаётся за полный.
   */
  lastFinishReason?: string;
  /** Счётчик повторных одинаковых тулов (exit-on-complete). */
  repeatedToolCount: number;
  /** Неудачи по тулу + distinct-заголовки для diagnoseRepeatedFailures. */
  toolFailureCounts: Map<string, { count: number; error: string; samples: string[] }>;
  /** RCV-8: тулы, успешно отработавшие в этом ходе — их нельзя отключать. */
  succeededToolsThisTurn: Set<string>;
  /** Тулы, по которым правило в память уже записано (дедупликация). */
  memoryRuleRecorded: Set<string>;
  /** Отключённые на ход тулы (не попадают в набор — слабая модель повторяла бы их). */
  disabledTools: Set<string>;
  schemaDisabledTools: Set<string>; // снимок схемы на старте хода (пуст) — кэш не ломается
  /** Тулы, по которым директива «отключён» уже отправлена (1 раз на тул). */
  toolDisabledNudged: Set<string>;
  /**
   * Сколько раз за прогон мутировался один и тот же целевой объект
   * (файл для edit_file/write_file, нормализованная команда для bash).
   * Детектирует «перфекционизм-цикл» — многократный edit→build→read по
   * одному файлу, который подряд-детекция дубликатов не видит (аргументы
   * каждый раз новые).
   */
  toolTargetCounts: Map<string, number>;
  /** Провалы подряд по «тул + цель»; цели с уже выданной директивой перечитать. */
  toolTargetFailures: Map<string, number>; targetFailureNudged: Set<string>;
  /** Ключи-цели, по которым nudge «закрывай задачу» уже отправлен (1 раз на цель). */
  cycleNudgedKeys: Set<string>;
  semanticLoopStopped: boolean; // семантическая петля bash достигла порога → форс-финал
  /** Прогресс тест/спек-артефактов: churn тестов без production-правок. */
  artifactChurn: ArtifactChurnState;
  /** Подряд одиночные question (батчинг) + nudge отправлен. */
  consecutiveSingleQuestions: number;
  questionBatchNudged: boolean;
  /** В этом прогоне был ответ [SECURITY BLOCKED] (вход для script-workaround nudge). */
  sawSecurityBlock: boolean;
  /** Nudge против скрипта-обхода блокировки уже отправлен. */
  scriptWorkaroundNudged: boolean;

  /** Совокупные prompt-токены от API (заменяются per-итерацию). */
  apiPromptTokens: number;
  /** Совокупные completion-токены от API (заменяются per-итерацию). */
  apiCompletionTokens: number;
  /** Совокупные символы ответов — fallback-оценка токенов, когда API не отдаёт usage. */
  apiCompletionChars: number;
  /** Совокупная стоимость вызовов по данным провайдера (USD). */
  apiCostUsd: number;
  /** Совокупная оценка prompt-токенов по итерациям — парный fallback к completion-символам. */
  estimatedPromptTokensTotal: number;
  /** Кеш-статистика последнего API-usage (заменяется per-итерацию). */
  cacheUsage?: CacheUsage;
  /** Накопительные кеш-токены за прогон. */
  cacheCachedTotal: number;
  cacheUncachedTotal: number;
  cacheWriteTotal: number;
  /** Источник кеш-данных за прогон. */
  cacheSource: "api" | "derived" | "none";
  /** Суммарная длительность LLM-вызовов; скорость: записи вызовов и decode-время. */
  totalLlmDuration: number; llmSpeedCalls: LlmCallSpeed[]; totalLlmDecodeMs: number;

  /** Снимок промпта прошлой итерации для оценки стабильности префикса. */
  prevPrompt?: PromptSnapshot;
  /** Дельта префикса текущей итерации — пишется в llm_usage. */
  prefixDelta?: PrefixDelta;
  /** Последний РЕАЛЬНЫЙ разрыв префикса (system/tools/history/volatile). */
  lastPrefixBreak?: PrefixDelta;

  /** Счётчик отклонений финального аудита. */
  auditRetries: number;
  /** Последняя сводка неудачного аудита — для сообщения об ошибке. */
  lastAuditSummary: string;
  criticCalls: number; // Вызовы критика за прогон.
  criticRepairCycles: number; // Израсходованные циклы починки.
  criticDegradedCycles: number; // AQC-3: деградации, после которых запрошен повтор.
  blockedClaimCycles: number; // BCP-2: искажения каноничной подсказки блокировки.
  toolCallsThisTurn: number; // BCP-3: всего вызовов тулов в текущем ходе.
  softToolBudget: number; // Эффективный бюджет хода, выведенный из maxToolIterations.
  softToolBudgetCeiling: number; // KE5QXH: потолок вызовов, который не расширяет прогресс.
  softBudgetNudged: boolean; planBudgetExtended: boolean; postBudgetPlanGraceUsed: boolean; // KE5QXH: директива «завершайся»; +8-форы плана.
  /** LM-2: деградация reasoning-переговоров уже записана в этом ходе. */
  reasoningDegradationLogged: boolean;
  /** LM-4: совет по tool-call parser уже записан в этом ходе. */
  toolcallHintLogged: boolean;
  /** Рабочие мутации с последнего вызова критика. */
  mutationsSinceCritic: number;
  /** Маркер seq на старте захода: критик видит только тул-события текущего захода. */
  criticHistoryMark: number;
  /** Сигнатуры уже показанных проблем критика (дедупликация). */
  seenCriticIssues: Set<string>;

  /** Счётчик пустых ответов. */
  emptyResponseRetries: number;
  /** Пустые ответы исчерпаны — итоговый результат success:false. */
  emptyResponseExhausted: boolean;
  /** Аудит провален после исчерпания повторов — итоговый результат success:false. */
  auditFailed: boolean;
  /** Финальный ответ принят — отменяет ошибку max_iters на последней итерации. */
  finalAnswerAccepted: boolean;
  /**
   * Подавление повтора после отклонения аудитом: повторный ответ на
   * уже-выполненную задачу естественно "повторяющийся" и не должен
   * сжигать бюджет халлюцинационных повторов.
   */
  suppressRepetitionRetry: boolean;
  /** Счётчик восстановимых ошибок LLM. */
  llmErrorRetries: number;
  /** Счётчик повторов после обрыва генерации до первого символа ответа. */
  truncationRetries: number;
  /** Прошлая итерация оборвалась до ответа — на этом вызове reasoning выключен. */
  iterForceNoReasoning: boolean;
  /** Явный `max_tokens` на этот вызов (эскалация бюджета); undefined — дефолт. */
  iterMaxTokensOverride: number | undefined;

  // Per-итерационные сигналы для reasoning policy. Сбрасываются каждый ход.
  /** Предыдущая итерация завершилась повтором из-за халлюцинации. */
  iterHallucinationRetry: boolean;
  /** Предыдущая итерация завершилась отклонением аудита. */
  iterAuditRejection: boolean;
  /** Предыдущая итерация завершилась восстановимой ошибкой LLM. */
  iterRecoverableLlmError: boolean;
  /** Предыдущая итерация вызвала plan create/re-plan. */
  iterPlanCreated: boolean;
  /** Предыдущая итерация содержала повторный вызов тула с теми же аргументами. */
  iterRepetitive: boolean;
}

/** Фабрика начального состояния цикла. */
export { createLoopState } from "./loop-state-init";

/**
 * Учитывает один пакет тулов: seen-ключи и кумулятивный прогресс хода.
 * Стрики (`consecutiveDuplicateBatches`) сбрасываются, эти счётчики — нет.
 */
export function recordBatchProgress(
  state: LoopState,
  keys: string[],
  duplicateBatch: boolean,
): void {
  for (const key of keys) {
    state.seenToolCalls.add(key);
    state.novelToolKeys.add(key);
  }
  state.totalBatches++;
  if (duplicateBatch) {
    state.duplicateBatches++;
    state.wastefulToolCalls++;
  }
}

/**
 * Сброс per-итерационных сигналов reasoning policy. Вызывается в цикле
 * ПОСЛЕ оценки политики (политика читает сигналы предыдущей итерации),
 * перед тем как новые сигналы будут выставлены на текущем ходу.
 */
export function clearIterationSignals(state: LoopState): void {
  state.iterHallucinationRetry = false;
  state.iterAuditRejection = false;
  state.iterRecoverableLlmError = false;
  state.iterPlanCreated = false;
  state.iterRepetitive = false;
  state.iterForceNoReasoning = false;
  state.iterMaxTokensOverride = undefined;
}

