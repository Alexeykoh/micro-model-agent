/** Исполнитель тулов: allowlist, плагины, таймауты, мемо read-only. */
import type { ToolContext, ToolCall, ToolResult, PluginManager } from "./types";
import type { ToolRegistry } from "./registry";
import { earlyToolRejection } from "./executor-reject";
import { AsyncLock } from "./async-lock";
import { t } from "../i18n/index";
import { ToolMemo } from "./executor-memo";
import {
  enforcePathArgs,
  enforceUrlArgs,
  createPathGuard,
} from "./executor-security";
import { runBeforeToolPlugins, runAfterToolPlugins } from "./executor-hooks";
import { pluginHandlerContext } from "./executor-plugin-ctx";
import { managedPolicyRejection } from "./executor-policy";
import { runToolWithTimeout } from "./executor-call";
import { toolDefinitionsForLLM, visibleToolTags } from "./tool-selection";
import { finalizeToolResult, logToolResult } from "./executor-result";
import { enforceFileOpsBudget, consumeFileOperation } from "./file-ops-budget";
import { enforceNoDlpMaskInArgs } from "./executor-dlp-mask";

/** Исполнитель: реестр, контекст, плагины, сессионное мемо. */
export class ToolExecutor {
  private registry: ToolRegistry;
  private ctx: ToolContext;
  private pluginManager: PluginManager;
  /** Сериализатор плагин-хуков, общий для родителя и его форков. */
  private hookLock: AsyncLock;
  /** Сессионное мемо read-only результатов; у форков общее хранилище. */
  private memo: ToolMemo;

  constructor(
    registry: ToolRegistry,
    ctx: ToolContext,
    pluginManager: PluginManager,
    /** Общий мемо форка: мутации субагента инвалидируют кеш чтений родителя. */
    memo: Map<string, { result: ToolResult; at: number }> = new Map(),
    /** Общий с родителем сериализатор плагин-хуков (см. AsyncLock). */
    hookLock: AsyncLock = new AsyncLock(),
  ) {
    this.registry = registry;
    this.ctx = ctx;
    this.pluginManager = pluginManager;
    this.memo = new ToolMemo(
      () => this.ctx.sessionId,
      memo,
      () => JSON.stringify(this.ctx.scope ?? null),
    );
    this.hookLock = hookLock;
  }

  /**
   * Изолированная копия исполнителя для КОНКУРЕНТНОГО вызова одного тула.
   * Клонирует ToolContext по дескрипторам, даёт собственные scope/cleanup/
   * activeCallId, но РАЗДЕЛЯЕТ мемо, реестр и (по умолчанию) менеджер плагинов.
   * @param pluginManager свой — субагенту: иначе состояние плагинов (застревание,
   *   счётчики флейлинга) считается общим с родителем (A5).
   */
  fork(pluginManager: PluginManager = this.pluginManager): ToolExecutor {
    const clone = Object.create(
      Object.getPrototypeOf(this.ctx),
      Object.getOwnPropertyDescriptors(this.ctx),
    ) as ToolContext;
    // Собственное мутабельное состояние вызова — иначе сиблинги перетрут
    // друг другу scope/cleanup/activeCallId.
    clone.cleanup = undefined;
    clone.activeCallId = undefined;
    const fork = new ToolExecutor(
      this.registry,
      clone,
      pluginManager,
      this.memo.entries,
      this.hookLock,
    );
    // subagent читает ctx.toolExecutor и передаёт его дочернему агенту: он
    // обязан видеть именно форк, а не родительский инстанс.
    clone.toolExecutor = fork;
    return fork;
  }

  /**
   * Запуск тула по имени с plain-аргументами (без call id и таймаут-обвязки).
   * Для внутреннего использования — напр. bash перенаправляет ошибочный
   * tool-call-как-команду в настоящий тул. Идёт через те же реестр и хуки.
   *
   * Внимание по реентрантности: временно подменяет `this.ctx`. Безопасно для
   * последовательных вызовов, но НЕ для конкурентных на одном инстансе —
   * будет гонка на подмене. Сейчас все вызовы последовательны (bash-редирект,
   * один subagent-тул); так и держать.
   */
  async executeByName(
    name: string,
    args: Record<string, unknown>,
    ctx?: ToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const prevCtx = this.ctx;
    if (ctx) this.ctx = ctx;
    try {
      return await this.execute(
        {
          id: `redirect_${Date.now()}`,
          name,
          arguments: args,
        },
        signal ?? this.ctx.abortSignal,
      );
    } finally {
      this.ctx = prevCtx;
    }
  }

  /** Есть ли тул с таким именем (проверка перед редиректами). */
  hasTool(name: string): boolean {
    return this.registry.has(name);
  }

  /**
   * Чтение мемо для `manualMemo`-тулов (bash). Возвращает откреплённую копию —
   * `toolCallId` вызывающий ставит сам.
   */
  memoGet(name: string, args: Record<string, unknown>): ToolResult | undefined {
    return this.memo.get(name, args);
  }

  /** Запись в мемо для `manualMemo`-тулов. Хранит откреплённую копию. */
  memoSet(name: string, args: Record<string, unknown>, result: ToolResult): void {
    this.memo.set(name, args, result);
  }

  /** Сброс мемо — после всего, что могло мутировать состояние. */
  memoInvalidate(): void {
    this.memo.invalidate();
  }

  /** Выполнить tool call: allowlist → плагины → хендлер → post-хуки. */
  async execute(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    // Ранние отказы (allowlist / неизвестный тул / теги) — в executor-reject.ts.
    const rejected = earlyToolRejection(this.registry, this.ctx, call);
    if (rejected) return rejected;
    const tool = this.registry.get(call.name)!;

    const policyBlock = managedPolicyRejection(this.ctx, tool, call);
    if (policyBlock) return policyBlock;

    // Enforcement политик тула — ОДНА точка (INV-9/10): scope/protected по
    // объявленным `pathArgs`, SSRF по `urlArgs` — ДО хендлера. Хендлер политику
    // не повторяет.
    const pathBlock = enforcePathArgs(this.ctx, tool, call);
    if (pathBlock) return pathBlock;
    const urlBlock = enforceUrlArgs(this.ctx, tool, call);
    if (urlBlock) return urlBlock;

    // Бюджет файловых операций для fs-write тулов, которые не считают сами
    // (download_file/restore_file/будущие) — иначе лимит обходится.
    const budgetBlock = enforceFileOpsBudget(this.ctx, tool, call);
    if (budgetBlock) return budgetBlock;

    // Маска DLP в аргументах записи — не данные: иначе агент «исправляет» файл
    // и записывает [REDACTED] вместо токена (ses_mxnd03w6).
    const maskBlock = enforceNoDlpMaskInArgs(tool, call);
    if (maskBlock) return maskBlock;

    // TOCTOU-хук: мутирующий тул повторяет проверку прямо перед операцией.
    this.ctx.pathGuard = createPathGuard(this.ctx, tool, call);

    // Снапшот до хендлера; дальше ровно один исход — commit или cancel в finally.
    this.ctx.fileChanges?.captureBefore(this.ctx, tool, call);
    let committed = false;
    try {
      // Плагин-хуки сериализованы общим hookLock: параллельные форки-сиблинги
      // не гоняют общее состояние плагинов (stuck-detector, lint, lsp) конкурентно.
      // Лок берём ТОЛЬКО при наличии хука — иначе лишний await сдвигал бы старт
      // хендлера на микрозадачу (ломало синхронный старт, напр. fake-timer тесты).
      const plugins = this.pluginManager.getAllPlugins();
      const beforePlugins = plugins.some((p) => p.onBeforeTool);
      const blocked = beforePlugins
        ? await this.hookLock.run(() => runBeforeToolPlugins(this.ctx, call, plugins, this.pluginManager))
        : null;
      if (blocked) return blocked;

      let result: ToolResult;
      // Мемоизированный повтор детерминированного чтения (cacheable): хендлер
      // пропускается, но общий хвост (post-плагины, логирование) идёт как обычно,
      // чтобы мемо-хит был неотличим от свежего прогона.
      const memoHit = tool.cacheable ? this.memoGet(call.name, call.arguments) : undefined;
      try {
        this.ctx.activeCallId = call.id;
        this.ctx.abortSignal = signal;
        const handlerCtx = pluginHandlerContext(this.ctx, tool, this.pluginManager);
        if (tool.interactive) {
          // Интерактивные тулы ждут ввода — без таймаута.
          result = memoHit ?? (await tool.handler(handlerCtx, call.arguments));
        } else {
          result = await runToolWithTimeout(this.ctx, tool, call, signal, memoHit, handlerCtx);
        }
        result.toolCallId = call.id;
      } catch (e: unknown) {
        // INV-15: исключение хендлера — это деградация исполнения, а не
        // содержательный отказ тула. Сигнал пишем здесь: `tool-batch-calls`
        // исключения уже не увидит, оно превращено в failed-результат.
        this.ctx.onDiagnostic?.({
          source: `tool:${call.name}`,
          operation: "tool.execute",
          kind: "failed",
          cause: e instanceof Error ? e.message : String(e),
          recoverable: true,
          detail: { toolCallId: call.id },
        });
        result = {
          success: false,
          output: `${t("error.prefix")}${e instanceof Error ? e.message : String(e)}`,
          toolCallId: call.id,
        };
      }

      result = finalizeToolResult(this.ctx, tool, call, result);
      committed = true;
      consumeFileOperation(this.ctx, tool, result.success);
      this.ctx.fileChanges?.captureAfter(call.id, result.success);
      this.memo.update(tool, call, result, memoHit);

      // После аборта post-плагины пропускаются целиком; signal виден хуку.
      const afterPlugins = plugins.some((p) => p.onAfterTool);
      if (signal?.aborted) {
        this.ctx.logger.debug(`Tool ${call.name}: abort, skipping onAfterTool plugins`);
      } else if (afterPlugins) {
        await this.hookLock.run(() => runAfterToolPlugins(this.ctx, call, result, signal, plugins, this.pluginManager));
      }

      logToolResult(this.ctx, call, result);
      return result;
    } finally {
      if (!committed) this.ctx.fileChanges?.cancel(call.id);
    }
  }

  /** Теги тулов, реально попавших в схему LLM (allowlist + overrides, гейт B12). */
  getVisibleTags(tags?: string[]): Set<string> {
    return visibleToolTags(this.registry, this.ctx, tags);
  }

  /** Определения тулов с учётом allowlist, per-session overrides и эксперимента. */
  getToolDefinitions(tags?: string[]): ReturnType<typeof toolDefinitionsForLLM> {
    return toolDefinitionsForLLM(this.registry, this.ctx, tags);
  }

  /** Активные теги и их замена (изоляция субагента: форк делит ctx по ссылке). */
  getActiveToolTags(): string[] { return [...(this.ctx.activeToolTags ?? [])]; }
  setActiveToolTags(tags: string[]): void { this.ctx.activeToolTags = [...tags]; }

  /**
   * Экспериментальные тулы на этой поверхности. `false` — жёстко выключены
   * (субагент); иначе решает `experimental.*` из живого конфига.
   */
  setExperimentalToolsEnabled(enabled: boolean): void {
    this.ctx.experimentalToolsEnabled = enabled;
  }

  /** Доступ к реестру. */
  getRegistry(): ToolRegistry {
    return this.registry;
  }

  /** Установить скоуп shared-исполнителя. */
  setScope(scope: import("./types").ToolScope | undefined): void {
    this.ctx.scope = scope;
  }

  /** Текущий скоуп shared-исполнителя (для compare-and-restore субагентов). */
  getScope(): import("./types").ToolScope | undefined {
    return this.ctx.scope;
  }

  /** Установить prompt-поверхность для интерактивных тулов. */
  setPromptIO(io?: import("./prompt-io").PromptIO): void {
    this.ctx.promptIO = io;
  }

  /** Задать приёмник диагностик fail-open путей тула (INV-15). Форки наследуют. */
  setDiagnosticSink(fn?: (diag: import("../output/types").Diagnostic) => void): void {
    this.ctx.onDiagnostic = fn;
  }

  /** Текущая глубина рекурсии субагентов. */
  getRecursionDepth(): number {
    return this.ctx.recursionDepth ?? 0;
  }

  /** Установить глубину рекурсии. */
  setRecursionDepth(depth: number): void {
    this.ctx.recursionDepth = depth;
  }

  /** Подменить LLM-провайдер в контексте. */
  updateProvider(provider: import("../llm/provider").LLMProvider): void {
    this.ctx.llmProvider = provider;
  }
}
