// Браузерный `PromptIO` для `mma web`: вопросы через SSE, ответы через `POST /api/answer`.
/**
 * Интерактивные тулы (`question`/`approve`) зовут `askText`/`askChoice`; вместо
 * терминала регистрируют висящий резолвер в shared `WebUiState`, бродкастят
 * SSE-событие `question` и закрываются ответом браузера через `POST /api/answer`
 * (см. `answer-api.ts`). Правило #11: интерактив идёт через ту же поверхность
 * `PromptIO` — отличается только транспорт.
 */
import type { PromptIO } from "../../../tools/prompt-io";
import type { InputOption, AskChoiceOptions } from "../../../tools/user-input";
import type { ToolDefinition } from "../../../tools/types";
import { questionTool } from "../../../tools/question";
import { approveTool } from "../../../tools/approve";
import { registerOwnedTools } from "../../../core/module-host";
import { broadcast, type RuntimeState, type SseTransport } from "../state";
import { WEBUI_QUESTION_TTL_MS } from "../../../config/timeouts";
import { logDegraded, type DiagnosticLogger } from "../../../logger/diagnose";

let questionSeq = 0;

/** Монотонный id висящего вопроса без коллизий. */
function nextQuestionId(): string {
  questionSeq += 1;
  return `q${Date.now().toString(36)}-${questionSeq}`;
}

/**
 * Приводит произвольный пейлоад браузера к массиву индексов для `askChoice`.
 * `-1` ({@link CUSTOM_INDEX}) сохраняется: метка пункта «свой ответ»,
 * который тул затем дорезолвит follow-up вызовом `askText`.
 */
function toIndexes(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    const n = typeof item === "number" ? item : Number(item);
    if (Number.isInteger(n) && n >= -1) out.push(n);
  }
  return out;
}

/** Приводит произвольный пейлоад браузера к строке для `askText`. */
function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  return String(value);
}

/** Висящий вопрос: резолвер ответа + сессия-владелец (для scoped cancel). */
export interface PendingQuestion {
  resolve: (value: unknown) => void;
  /** Сессия-владелец; undefined — legacy (main-раннер без фабрики). */
  sessionId?: string;
  /** Таймер TTL: закрытый таб не держит слот вечно. */
  timer?: ReturnType<typeof setTimeout>;
}

/** Состояние вопроса: рантайм + логгер для диагностики истечения. */
type QuestionState = RuntimeState & SseTransport & { logger?: DiagnosticLogger };

/** Опции браузерного `PromptIO` (TTL подменяется в тестах). */
export interface WebPromptIOOptions {
  ttlMs?: number;
}

/** Регистрирует висящий вопрос, бродкастит его, резолвится приведённым ответом. */
function ask<T>(
  state: QuestionState,
  payload: Record<string, unknown>,
  coerce: (value: unknown) => T,
  sessionId?: string,
  ttlMs: number = WEBUI_QUESTION_TTL_MS,
): Promise<T> {
  return new Promise((resolve) => {
    const id = nextQuestionId();
    const timer = setTimeout(() => {
      const pending = state.pendingQuestions.get(id);
      if (!pending) return;
      state.pendingQuestions.delete(id);
      // INV-15: «не ответили» не должно выглядеть как «вопрос не задавали».
      logDegraded(state.logger, {
        source: "module:webui",
        operation: "webui.question_timeout",
        kind: "degraded",
        cause: `no answer within ${ttlMs} ms`,
        detail: { id },
      });
      broadcast(
        { type: "question_timeout", ts: Date.now(), id, ...(sessionId ? { sessionId } : {}) },
        state,
      );
      pending.resolve(undefined);
    }, ttlMs);
    state.pendingQuestions.set(id, { resolve: (value) => resolve(coerce(value)), sessionId, timer });
    broadcast({ type: "question", ts: Date.now(), id, ...(sessionId ? { sessionId } : {}), ...payload }, state);
  });
}

/**
 * Браузерный `PromptIO`: спрашивает через SSE, закрывается в `resolveAnswer`.
 * С `sessionId` вопрос тегируется сессией-владельцем: параллельные ходы
 * кладут карточку в правильную вкладку, interrupt чистит только свои.
 */
export function createWebPromptIO(
  state: QuestionState,
  sessionId?: string,
  opts: WebPromptIOOptions = {},
): PromptIO {
  const ttlMs = opts.ttlMs ?? WEBUI_QUESTION_TTL_MS;
  return {
    askText(question) {
      return ask(state, { text: question, kind: "text" }, toText, sessionId, ttlMs);
    },
    askChoice(question, options: InputOption[], opts: AskChoiceOptions = {}) {
      return ask(
        state,
        {
          text: question,
          kind: "choice",
          options: options.map((o) => o.label ?? String(o)),
          multiple: !!opts.multiple,
          allowCustom: !!opts.allowCustom,
        },
        toIndexes,
        sessionId,
        ttlMs,
      );
    },
  };
}

/** Закрывает висящий вопрос по id. False — id неизвестен. */
export function resolveAnswer(state: RuntimeState & SseTransport, id: string, value: unknown): boolean {
  const pending = state.pendingQuestions.get(id);
  if (!pending) return false;
  if (pending.timer) clearTimeout(pending.timer);
  state.pendingQuestions.delete(id);
  pending.resolve(value);
  return true;
}

/**
 * Закрывает висящие вопросы через `undefined` (тулы прочтут пусто/`[]`).
 * Звать на interrupt/shutdown, чтобы заблокированный `question`/`approve`
 * не держал ход после того, как браузер перестал отвечать.
 * Без sessionId — все (legacy); со строкой — только вопросы этой сессии
 * (плюс нетегированные legacy — fail-safe от вечного виса); с null —
 * только нетегированные (legacy-слот в фабричном режиме не трогает чужие).
 */
export function cancelPendingQuestions(state: RuntimeState & SseTransport, sessionId?: string | null): void {
  const pending: PendingQuestion[] = [];
  for (const [id, q] of state.pendingQuestions) {
    if (sessionId === undefined) {
      pending.push(q);
      state.pendingQuestions.delete(id);
    } else if (sessionId === null) {
      if (q.sessionId == null) {
        pending.push(q);
        state.pendingQuestions.delete(id);
      }
    } else if (q.sessionId === sessionId || q.sessionId == null) {
      pending.push(q);
      state.pendingQuestions.delete(id);
    }
  }
  for (const q of pending) {
    if (q.timer) clearTimeout(q.timer);
    q.resolve(undefined);
  }
}

/** Минимальная поверхность агента для инсталлера (без импорта `Agent`). */
export interface PromptIOAgent {
  setPromptIO(io?: PromptIO): void;
}

/** Минимальная поверхность реестра (без импорта `ToolRegistry`). */
export interface PromptIORegistry {
  has(name: string): boolean;
  register(tool: ToolDefinition, owner?: string): void;
  /** Полный каталог для панели Tools; у настоящего `ToolRegistry` есть. */
  getAll?(): ToolDefinition[];
}

/**
 * Веб-онли wiring: регистрирует интерактивные тулы, снимает `exitOnComplete`
 * с shared тул-контекста (веб-ходы интерактивны, не one-shot — иначе
 * `question`/`approve` коротко замыкаются) и ставит браузерный `PromptIO`.
 * Терминал сюда не ходит, его поведение не меняется.
 */
export function installWebPromptIO(deps: {
  state: RuntimeState & SseTransport;
  agent: PromptIOAgent;
  registry?: PromptIORegistry;
  toolCtx?: { exitOnComplete?: boolean };
  /** Сессия-владелец вопросов (параллельные раннеры тегируют свои). */
  sessionId?: string;
}): PromptIO {
  if (deps.registry) {
    const registry = deps.registry;
    registerOwnedTools(
      registry,
      [questionTool, approveTool]
        .filter((tool) => !registry.has(tool.name))
        .map((tool) => ({ tool, owner: "core" })),
    );
  }
  if (deps.toolCtx) deps.toolCtx.exitOnComplete = false;
  const io = createWebPromptIO(deps.state, deps.sessionId);
  deps.agent.setPromptIO(io);
  return io;
}
