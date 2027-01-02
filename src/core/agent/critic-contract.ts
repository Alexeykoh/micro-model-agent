// Контракт вентиля критика: зависимости, действие и опции. Вынесено из
// `critic-gate.ts` (правило ≤300); реэкспортируется оттуда для совместимости.
import type { Logger } from "../../logger/app-logger";
import type { ContextManager } from "../../core/context/manager";
import type { CriticStage, CriticVerdict, EvidencePack } from "../../modules/critic/types";
import type { SessionLogger } from "../session-logger";
import type { OnMeta } from "../types";
import type { LoopState } from "./loop-state";

/** Зависимости вентиля критика: состояние, логгеры, события тулов хода. */
export interface CriticGateDeps {
  state: LoopState;
  iteration: number;
  logger: Logger;
  contextManager: ContextManager;
  slog: SessionLogger;
  task: string;
  /** Рабочая директория — нужна для проверки файловых утверждений критика (BCP-1). */
  baseDir?: string;
  /** ID сессии — изолирует in-memory улики web_fetch между сессиями serve. */
  sessionId?: string;
  planSummary?: string;
  /** Незакрытые шаги плана (S5): критик видит, что работа не завершена. */
  planPendingSteps?: string[];
  planPendingStepsTotal?: number;
  toolEvents: Array<{
    tool: string;
    args?: Record<string, unknown>;
    ok?: boolean;
    output?: string;
    /** Относительный путь сохранённой страницы web_fetch (дочитывается в пакете). */
    fullPath?: string;
  }>;
  /** True, если проверка идёт прямо перед принятием финального ответа. */
  beforeFinish: boolean;
  /**
   * Финальный текст ответа (для ходов без work-мутаций — чат-доставка).
   * Обрезается и редактируется в buildEvidencePack, не раньше.
   */
  answerText?: string;
  /**
   * Срез заметок памяти из системного промпта хода (строит вызывающая
   * сторона через `buildMemoryExcerpt`). Без него критик не отличает
   * restate памяти от выдумки.
   */
  memoryExcerpt?: string;
  /**
   * Мета-канал для `retract`: repair/advice отклоняет уже отстримленный
   * черновик, потребители убирают его до переответа (иначе дубль в ленте).
   */
  onMeta?: OnMeta;
  /** Форс-финал: тулы уже отключены — критик не ретраит и не ретрактит ответ. */
  forcedFinal?: boolean;
}

/**
 * Действие вентиля: пропустить, переспросить или сообщить о деградации.
 * `degraded` (AQC-3) возвращается только когда есть шаг плана с check-контрактом:
 * чат-доставка сохраняет fail-open с записью (INV-15).
 */
export type CriticAction = "pass" | "retry" | "degraded";

/** Опции вентиля: лимиты, верификатор и сборщик evidence-пакета. */
export interface CriticGateOptions {
  enabled: boolean;
  maxCalls: number;
  maxRepairCycles: number;
  /**
   * Потолок на всю проверку за один гейт (все проходы `verify`), мс.
   * Не задан — без дедлайна (поведение v1). См. `critic.timeoutMs` — это
   * ДРУГОЙ таймер: обёртка вокруг одного провайдерского запроса.
   */
  budgetMs?: number;
  verify: (
    pack: EvidencePack,
    signal?: AbortSignal,
    onStage?: (stage: CriticStage) => void,
  ) => Promise<CriticVerdict | null>;
  buildPack: (deps: CriticGateDeps) => EvidencePack;
  signal?: AbortSignal;
  /**
   * Точка перекрытия (S17): вызывается перед дорогим вызовом верификатора,
   * чтобы финальный аудит стартовал параллельно. Порядок принятия решений
   * (hallucination → critic → audit) это не меняет.
   */
  onBeforeVerify?: () => void;
  /**
   * Последняя причина деградации, сообщённая клиентом критика (INV-C4).
   * Клиент знает причину («call_timeout», «обрезано по maxTokens», «не
   * разобрали JSON»), гейт — нет: он видит только `null`. Без этого хука
   * `critic_error` в сессии писал «no verdict returned» — причину отказа
   * было видно только в app-логе.
   */
  degradationReason?: () => string | undefined;
}
