// Клиент контр-агента: верификация пакета доказательств с опциональным read-only контуром.
import type { LLMProvider, Message } from "../../llm/provider";
import { LLM_REQUEST_TIMEOUT_MS } from "../../config/timeouts";
import type { CriticRunCheck, CriticStage, CriticVerdict, EvidencePack } from "./types";
import { parseVerdictDetailed } from "./verdict";
import { verifyWithChecks } from "./client-checks";
import { describe, renderPack, truncate } from "./client-render";

export { parseVerdict, parseVerdictDetailed, type ParsedVerdict } from "./verdict";
export type { CriticRunCheck, CriticStage } from "./types";

export const CRITIC_SYSTEM_PROMPT = `You are a strict but fair verifier ("counter-agent") reviewing an AI agent's in-progress work.
Rules:
- Flag ONLY issues that can be verified from the evidence provided. Do not speculate or invent.
- Do not nitpick style, wording, or preferences unless the user's task demanded it.
- "First N lines" includes blank lines: a blank line visibly present in a code block counts; do not claim it is missing or demand numbering.
- If the evidence is insufficient to judge, return status "ok" (prefer silence over noise).
- A chat-delivered answer (ANSWER section) can fully satisfy the task without any files or commands; absence of changed files is NOT itself an issue when ANSWER contains the requested result.
- CONFIG DIR is outside the workspace by design: a file read under CONFIG DIR is valid config evidence; do not report it as a missing workspace file.
- Numeric/price/model claims presented as facts require TOOL GROUNDING: verified=true when the stated figures appear in any successful tool output (web_fetch/web_search, bash/API/plugin output) or WEB FETCH EXCERPTS. If absent everywhere, that is a "concern" (fabricated data).
- Figures present verbatim in WEB FETCH EXCERPTS or the TOOL TRAIL are grounded — do NOT flag them or demand re-fetching. When the current turn has no web tool events, do not claim "no web grounding" if the answer only restates earlier established facts. Missing external credentials or a disabled plugin permission that ANSWER honestly reports is NOT a concern — suggest enabling it, do not fail the task.
- MEMORY GROUNDING: figures that are explicitly attributed in ANSWER to a dated memory note AND appear verbatim in the MEMORY section are grounded — do NOT flag them and do NOT demand a web re-fetch. Memory notes live in the memory-store files under CONFIG DIR (facts.md, errors.md, etc.) and are checkable via read_file, not via globbing for note-like filenames. If the note date is stale, the answer must say the figures come from that dated note and are not re-verified — require that marking (info at most), not a web re-run.
- "critical" = the task's stated result is demonstrably not delivered. "concern" = a concrete, checkable gap. "info" = minor.
- If PLAN PENDING STEPS is non-empty and the TOOL TRAIL shows no work that closes them, that is "critical": honestly saying "I could not do it" does not satisfy the task while the tools to do it were available.
- Do NOT mark "critical" when the TOOL TRAIL shows the tool was unavailable (shell unavailable / [SECURITY BLOCKED]) and ANSWER asks the user or the plan marks the step skipped — that is a "concern" with a suggestion, not fabrication.
- Every issue must reference concrete evidence (file, command, output).
Reply with JSON ONLY:
{"status":"ok|concern|critical","summary":"one line","issues":[{"severity":"info|concern|critical","claim":"...","problem":"...","suggestion":"...","evidence":"..."}]}`;

/** Опции клиента критика: провайдер, бюджеты, канал диагностики. */
export interface CriticClientOptions {
  provider: LLMProvider;
  /**
   * Минимальный лимит токенов на один LLM-вызов критика. Реальный лимит
   * = max(это значение, `provider.maxCompletionTokens`): критик НЕ режет
   * бюджет провайдера (INV-C5) — иначе reasoning-токены съедали весь лимит,
   * `finish_reason: length` давал пустой вердикт и fail-open.
   */
  maxTokens?: number;
  /**
   * Таймаут **одного** LLM-вызова, мс. Раньше это был общий бюджет на всю
   * цепочку из трёх проходов: на длинном пакете доказательств второй проход
   * успевал выесть остаток первого и ронял вердикт в fail-open.
   */
  timeoutMs?: number;
  /**
   * Канал диагностики деградации (`critic_degraded: <reason>`). Критик
   * fail-open по контракту, но молчаливый pass неотличим от успеха —
   * каждый отказ обязан быть виден в логе (§5.8 аудита).
   */
  onDiagnostic?: (message: string) => void;
  /**
   * Живой прогресс проверки: какой проход идёт, какие проверки запрошены и чем
   * закончился каждый шаг. Нужен, чтобы «проверяю результат…» не висело
   * безымянно минутами (что именно и сколько).
   */
  onStage?: (stage: CriticStage) => void;
}

/**
 * Минимальный лимит токенов вердикта, если провайдер своего не объявил:
 * хватает на JSON с issues на длинном пакете.
 */
const DEFAULT_MAX_TOKENS = 2048;
/** Дефолтный таймаут вызова критика: не короче провайдерского request-дедлайна. */
const DEFAULT_TIMEOUT_MS = LLM_REQUEST_TIMEOUT_MS;

/**
 * Префикс диагностики деградации. Потребитель (г��йт) снимает его, чтобы
 * положить РЕАЛЬНУЮ причину отказа в `critic_error` сессии (INV-C4):
 * «не дождался» и «ответ упёрся в лимит токенов» — разные вещи.
 */
export const CRITIC_DEGRADED_PREFIX = "critic_degraded: ";

/**
 * Таймаут одного вызова критика. Отдельный тип нужен, чтобы вызывающий проход
 * не перекрывал уже записанную причину своим `llm_error`: «не дождался» и
 * «провайдер упал» — разные вещи (INV-C4).
 */
class CriticCallTimeout extends Error {
  constructor(readonly budgetMs: number) {
    super(`critic call exceeded ${budgetMs}ms`);
    this.name = "CriticCallTimeout";
  }
}

/** Клиент критика: судит пакет доказательств, при concern/critical — до 3 read-only проверок. */
export class CriticClient {
  /** Прогресс текущего вызова `verify` (не переживает ход). */
  private stageSink: ((stage: CriticStage) => void) | undefined;

  constructor(private readonly opts: CriticClientOptions) {}

  isEnabled(): boolean {
    return true;
  }

  /**
   * Верифицирует пакет доказательств (Phase 2: опциональный ограниченный тул-контур).
   *
   * Проход 1 судит пакет как есть (поведение v1). При concern/critical с
   * раннером `runCheck` проход 2 даёт критику до 3 read-only проверок,
   * проход 3 выносит финальный вердикт по их выводам. Вся цепочка делит
   * один таймаут-бюджет и откатывается к вердикту прохода 1
   * (или null, если упал сам проход 1) — глубина верификации best-effort,
   * никогда не блокирует.
   */
  async verify(
    pack: EvidencePack,
    signal?: AbortSignal,
    opts?: { runCheck?: CriticRunCheck; onStage?: (stage: CriticStage) => void },
  ): Promise<CriticVerdict | null> {
    this.stageSink = opts?.onStage ?? this.opts.onStage;
    try {
      const messages: Message[] = [
        { role: "system", content: CRITIC_SYSTEM_PROMPT },
        { role: "user", content: renderPack(pack) },
      ];
      this.stage({ stage: "verdict", pass: 1 });
      let firstRaw = await this.chat(messages, signal);
      let first = this.parseVerdictChecked(firstRaw, "pass-1");
      // Малая модель иногда отвечает tool-call XML вместо JSON. Один
      // корректирующий повтор дешевле, чем потерять критика на весь ход.
      if (!first && !signal?.aborted) {
        const retryMessages: Message[] = [
          ...messages,
          {
            role: "user",
            content:
              "Your previous reply was not valid JSON. Reply with JSON ONLY, matching the schema; no prose and no tool calls.",
          },
        ];
        this.stage({ stage: "verdict", pass: 1 });
        firstRaw = await this.chat(retryMessages, signal);
        first = this.parseVerdictChecked(firstRaw, "pass-1-retry");
      }
      this.stage({ stage: "verdict", pass: 1, verdict: first ?? undefined });
      if (!first || first.status === "ok" || !opts?.runCheck) return first;
      return await verifyWithChecks(
        {
          chat: (m, s) => this.chat(m, s),
          parseVerdictChecked: (raw, stage) => this.parseVerdictChecked(raw, stage),
          stage: (event) => this.stage(event),
          degrade: (reason) => this.degrade(reason),
        },
        messages,
        firstRaw,
        first,
        signal,
        opts.runCheck,
      );
    } catch (err) {
      // Отмена пользователем — не деградация: причина уже видна в ленте (Esc).
      if (signal?.aborted) return null;
      // Причину таймаута уже записал `chat`; перекрывать её `llm_error` нельзя.
      if (!(err instanceof CriticCallTimeout)) this.degrade(`llm_error: ${describe(err)}`);
      return null;
    } finally {
      this.stageSink = undefined;
    }
  }

  private stage(event: CriticStage): void {
    try {
      this.stageSink?.(event);
    } catch {
      /* прогресс не имеет права уронить проверку */
    }
  }

  /**
   * Разбор вердикта с обязательным отчётом о деградации: нечитаемый ответ —
   * это `critic_degraded`, а «вердикта нет» молчать не должен.
   */
  private parseVerdictChecked(raw: string, stage: string): CriticVerdict | null {
    const parsed = parseVerdictDetailed(raw);
    if (!parsed.verdict) {
      this.degrade(`unparseable_verdict (${stage}): ${truncate(raw, 120)}`);
      return null;
    }
    if (parsed.repaired) {
      // jsonrepair спас обрезанный по maxTokens вердикт — получен валидный
      // JSON, но не тот, что сказала модель. Для «ok» это ложный pass.
      this.degrade(`repaired_verdict (${stage}): ${truncate(raw, 120)}`);
    }
    return parsed.verdict;
  }

  private degrade(reason: string): void {
    this.opts.onDiagnostic?.(`${CRITIC_DEGRADED_PREFIX}${reason}`);
  }

  /**
   * Эффективный лимит completion-токенов для вызова критика.
   *
   * Правило (INV-C5): критик не перекрывает лимит провайдера вниз. Модель с
   * reasoning съедает токены ДО ответа, и обрезанный по `max_tokens` вердикт
   * приходит пустым (finish_reason "length" → LlmError → fail-open). Если у
   * провайдера лимит не задан — берём свой `maxTokens`.
   */
  private effectiveMaxTokens(): number | undefined {
    const own = this.opts.maxTokens ?? DEFAULT_MAX_TOKENS;
    const providerCap = this.opts.provider.maxCompletionTokens;
    if (providerCap === undefined) return own;
    return Math.max(own, providerCap);
  }

  /** Один LLM-вызов под собственным таймаутом + внешней отменой. */
  private async chat(messages: Message[], signal?: AbortSignal): Promise<string> {
    const budget = this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Дедлайн — отдельный промис, а не только abort: провайдер, который не
    // слушает signal (живой случай аудита — поток LM Studio «terminated» через
    // 83–120 с при timeoutMs=15000), иначе удерживает вызов сколько захочет.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new CriticCallTimeout(budget));
      }, budget);
    });
    deadline.catch(() => {}); // проигравший гонку reject не должен стать unhandled
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);
    if (signal?.aborted) controller.abort();
    const iterator = this.opts.provider
      .chat(messages, undefined, controller.signal, {
        maxTokens: this.effectiveMaxTokens(),
        reasoningEffort: "none",
        purpose: "critic",
      })
      [Symbol.asyncIterator]();
    try {
      let text = "";
      for (;;) {
        const step = iterator.next();
        step.catch(() => {}); // после таймаута этот промис уже никому не нужен
        const next = await Promise.race([step, deadline]);
        if (next.done) break;
        const chunk = next.value;
        if (chunk.type === "text" && chunk.content) text += chunk.content;
      }
      return text;
    } catch (err) {
      // Причину снимаем здесь: abort роняет for-await, а пост-цикловый check
      // был недостижим, и таймаут маскировался под llm_error.
      if (timedOut && !signal?.aborted) {
        this.degrade(`call_timeout (${budget}ms)`);
        throw err instanceof CriticCallTimeout ? err : new CriticCallTimeout(budget);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      // Погасить поток, оставшийся висеть после таймаута/отмены.
      const closed = iterator.return?.();
      if (closed) closed.catch(() => {});
    }
  }
}
