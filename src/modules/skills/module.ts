// Модуль скиллов: ленивая загрузка в бюджет токенов и блок системного промпта.
import type { AgentModule, AgentPlugin } from "../types";
import type { PromptBlock } from "../../core/types";
import { SkillsLoader, type SkillMeta } from "./loader";
import { CATALOG_LIMIT } from "./catalog";
import { LoadedEvents, type LoadedSkillRef, type SessionLoadedRef } from "./loaded-events";
import type { SkillUsage } from "./usage";
import { t } from "../../i18n/index";
import { estimateTokens } from "../../llm/token-counter";
import { checkLoadBudget, SKILLS_LOADED_TOKENS_CAP, type LoadResult } from "./load-budget";
import { autoLoadSkill } from "./auto-load";
import { createSkillsCatalog, type SkillsCatalog, type SkillSources } from "./catalog-state";
import { buildPromptBlocks, buildSystemPromptBlock, catalogBlock, loadedBlock } from "./prompt-blocks";
export { SKILLS_LOADED_TOKENS_CAP } from "./load-budget";
export type { LoadResult } from "./load-budget";
export type { SkillSources } from "./catalog-state";

/**
 * Каталог/usage/бюджет процессные (общий `catalog`), загруженные тела, токены
 * и события — на сессию. `fork()` даёт сессионный инстанс, не копируя каталог.
 */
export class SkillsModule implements AgentModule {
  name = "skills";

  private catalog: SkillsCatalog;
  private seenGeneration: number;
  private loadedSkills: Map<string, SkillMeta> = new Map();
  /** Скиллы, принудительно выключенные пользователем: автозагрузка их не вернёт. */
  private suppressed = new Set<string>();
  private readonly loadedEvents = new LoadedEvents();
  private currentTokens = 0;
  private sessionId?: string;

  constructor(
    availableSkills: SkillMeta[],
    budget: number | (() => number),
    sources?: SkillSources,
    usage?: SkillUsage,
    catalogLimit: number = CATALOG_LIMIT,
  ) {
    const budgetOf = typeof budget === "function" ? budget : () => budget;
    this.catalog = createSkillsCatalog(availableSkills, budgetOf, sources, usage, catalogLimit);
    this.seenGeneration = 0;
  }

  /** Сессионная копия: общий каталог, свежие загруженные тела и бюджет. */
  fork(sessionId?: string): SkillsModule {
    const copy = new SkillsModule(
      this.catalog.skills,
      this.catalog.budgetOf,
      this.catalog.sources,
      this.catalog.usage,
      this.catalog.catalogLimit,
    );
    copy.catalog = this.catalog;
    copy.seenGeneration = this.catalog.generation;
    copy.sessionId = sessionId;
    if (sessionId) this.catalog.sessions.set(sessionId, copy);
    return copy;
  }

  /** Форк сессии (для REST и приветствия SSE); undefined — нет такого раннера. */
  sessionFor(sessionId: string): SkillsModule | undefined {
    return this.catalog.sessions.get(sessionId) as SkillsModule | undefined;
  }

  /** Убрать форк при удалении сессии, чтобы реестр не рос. */
  dropSession(sessionId: string): void {
    this.catalog.sessions.delete(sessionId);
  }

  /** Безопасный вид загруженных скиллов сессии (для REST/SSE). */
  getSessionLoaded(sessionId: string): LoadedSkillRef[] {
    const session = this.sessionFor(sessionId);
    if (!session) return [];
    return session.getLoaded().map((s) => ({ name: s.name, kind: s.kind }));
  }

  /** Подписка на изменения во всех сессиях (веб-мост SSE). */
  onSessionChange(cb: (ref: SessionLoadedRef) => void): () => void {
    return this.catalog.sessionEvents.subscribe(cb);
  }

  /** Оповестить локальных подписчиков и общий сессионный хаб. */
  private notify(): void {
    const loaded = [...this.loadedSkills.values()];
    this.loadedEvents.notify(loaded);
    this.catalog.sessionEvents.notify(this.sessionId ?? "", loaded);
  }

  /** Rescan обновил каталог — лениво вычищаем исчезнувшие тела. */
  private syncCatalog(): void {
    if (this.seenGeneration === this.catalog.generation) return;
    const names = new Set(this.catalog.skills.map((s) => s.name));
    for (const name of [...this.suppressed]) if (!names.has(name)) this.suppressed.delete(name);
    let removed = false;
    for (const [name, skill] of [...this.loadedSkills]) {
      if (!names.has(name)) {
        this.loadedSkills.delete(name);
        this.currentTokens -= this.estimateTokens(skill.content);
        removed = true;
      }
    }
    this.seenGeneration = this.catalog.generation;
    if (removed) this.notify();
  }

  /** Нет скиллов — тул `load_skill` не регистрируется (аудит §2.7). */
  hasAny(): boolean {
    return this.catalog.skills.length > 0;
  }

  /** Честный health: ошибка пересканирования → degraded (INV-6). */
  health(): { status: "ok" | "degraded" | "failed"; reason?: string } {
    const err = this.catalog.lastReloadError;
    if (err) return { status: "degraded", reason: `skills rescan failed: ${err}` };
    return { status: "ok" };
  }

  /** Rescan каталога: мутация общего каталога, форки подхватят на чтении. */
  reload(rescan: () => SkillMeta[]): { added: number; removed: number } {
    let next: SkillMeta[];
    try {
      next = rescan();
      this.catalog.lastReloadError = null;
    } catch (err) {
      this.catalog.lastReloadError = err instanceof Error ? err.message : String(err);
      throw err;
    }
    const before = new Set(this.catalog.skills.map((s) => s.name));
    const after = new Set(next.map((s) => s.name));
    this.catalog.skills = next;
    this.catalog.generation++;
    this.syncCatalog();
    return {
      added: [...after].filter((n) => !before.has(n)).length,
      removed: [...before].filter((n) => !after.has(n)).length,
    };
  }

  reloadSources(): { added: number; removed: number } {
    const sources = this.catalog.sources;
    if (!sources) return { added: 0, removed: 0 };
    const loader = new SkillsLoader();
    return this.reload(() =>
      loader.loadFromAllSources(sources.builtinDir, sources.globalDir, sources.projectDir),
    );
  }

  getSources(): SkillSources | undefined {
    return this.catalog.sources;
  }

  loadByName(name: string): LoadResult {
    this.syncCatalog();
    if (this.loadedSkills.has(name)) {
      return { success: false, message: t("skill.already_loaded", { name }) };
    }
    const skill = this.catalog.skills.find((s) => s.name === name);
    if (!skill) return { success: false, message: t("skill.not_found", { name }) };
    return this.tryLoad(skill);
  }

  unload(name: string): boolean {
    this.syncCatalog();
    const skill = this.loadedSkills.get(name);
    if (!skill) return false;
    this.loadedSkills.delete(name);
    this.currentTokens -= this.estimateTokens(skill.content);
    this.notify();
    return true;
  }

  getLoaded(): SkillMeta[] {
    this.syncCatalog();
    return Array.from(this.loadedSkills.values());
  }

  getAvailable(): SkillMeta[] {
    return this.catalog.skills;
  }

  /** Ручной тумблер (веб/UI): принудительно загрузить или выключить скилл. */
  setSkillLoaded(
    sessionId: string | null,
    name: string,
    enabled: boolean,
  ): { ok: boolean; error?: string } {
    if (!this.findByName(name)) return { ok: false, error: "not_found" };
    let target: SkillsModule = this;
    if (sessionId) {
      const existing = this.catalog.sessions.get(sessionId) as SkillsModule | undefined;
      target = existing ?? this.fork(sessionId);
    }
    target.syncCatalog();
    target.suppressed.delete(name);
    if (!enabled) {
      target.suppressed.add(name);
      target.unload(name);
      return { ok: true };
    }
    if (target.loadedSkills.has(name)) return { ok: true };
    const result = target.loadByName(name);
    return result.success ? { ok: true } : { ok: false, error: result.message };
  }

  onChange(cb: (loaded: LoadedSkillRef[]) => void): () => void {
    return this.loadedEvents.subscribe(cb);
  }

  findByName(name: string): SkillMeta | undefined {
    return this.catalog.skills.find((s) => s.name === name);
  }

  search(query: string): SkillMeta[] {
    const q = query.toLowerCase();
    return this.catalog.skills.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
    );
  }

  getBudget(): { used: number; total: number; remaining: number } {
    this.syncCatalog();
    const total = this.catalog.budgetOf();
    return { used: this.currentTokens, total, remaining: total - this.currentTokens };
  }

  /** Бюджет с учётом SKILLS_LOADED_TOKENS_CAP — его видят тулы. */
  getEffectiveBudget(): { used: number; total: number; remaining: number } {
    this.syncCatalog();
    const total = Math.min(this.catalog.budgetOf(), SKILLS_LOADED_TOKENS_CAP);
    return { used: this.currentTokens, total, remaining: total - this.currentTokens };
  }

  getSkillContent(name: string): string | null {
    this.syncCatalog();
    const skill = this.loadedSkills.get(name);
    return skill ? skill.content : null;
  }

  getSystemPromptBlock(): PromptBlock | null {
    return buildSystemPromptBlock(this.catalog, this.getLoaded());
  }

  getPromptBlocks(): PromptBlock[] {
    return buildPromptBlocks(this.catalog, this.getLoaded());
  }

  getCatalogBlock(): PromptBlock | null {
    return catalogBlock(this.catalog);
  }

  getLoadedBlock(): PromptBlock | null {
    return loadedBlock(this.getLoaded());
  }

  /** Хуки: автозагрузка до первого LLM-вызова, bodies — через системный блок. */
  getPlugin(): AgentPlugin {
    return {
      name: "skills",
      description: "discovers and loads agent skills",
      onSessionStart: () => {},
      onBeforeThink: (ctx) =>
        autoLoadSkill(ctx, {
          available: () => this.catalog.skills.filter((s) => !this.suppressed.has(s.name)),
          isLoaded: (name) => {
            this.syncCatalog();
            return this.loadedSkills.has(name);
          },
          load: (name) => this.loadByName(name),
        }),
    };
  }

  private tryLoad(skill: SkillMeta): LoadResult {
    const decision = checkLoadBudget(skill, this.catalog.budgetOf(), this.currentTokens);
    if (!decision.ok) return { success: false, message: decision.message };
    const { tokens, effectiveBudget } = decision;
    this.loadedSkills.set(skill.name, skill);
    this.currentTokens += tokens;
    this.catalog.usage?.recordLoad(skill.name);
    this.notify();
    return {
      success: true,
      message: t("skill.loaded", {
        name: skill.name,
        tokens,
        remaining: effectiveBudget - this.currentTokens,
      }),
      skill,
    };
  }

  private estimateTokens(text: string): number {
    return estimateTokens(text);
  }
}
