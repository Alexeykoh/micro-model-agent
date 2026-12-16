// Settings controls barrel + information architecture (панель → секции).
// Рендереры живут в `control-renderers.ts`, таблица и edition-фильтр — здесь;
// реэкспорт сохраняет прежние импорты из `controls.js`.
import type { Dict } from "../core/store/types.js";
export { validateJson, controlFor, type JsonValidation } from "./control-renderers.js";
// Single source of truth for the settings information architecture.
//
// Every panel is a list of *named sections* — the title must describe exactly
// what is inside (research: settings fail when category names do not match the
// controls under them, and when an "Advanced" bucket collects unrelated keys).
// `search` (settings.js) indexes the same table, so a key can never be
// reachable but unfindable.
//
// Panel ids match `data-p` / `data-panel` in index.html. Panels with custom
// bodies (model, ui, memory, skills, plugins) render their own content first
// and then these sections.
export const PANEL_SECTIONS: Record<string, Dict[]> = {
  general: [
    { id: "general.interface", titleKey: "web.settings.sec.general.interface", keys: ["locale", "ui.verbosity"] },
    { id: "general.agent", titleKey: "web.settings.sec.general.agent", descKey: "web.settings.sec.general.agent.desc", keys: ["maxToolIterations", "stuckThreshold", "autoPlan", "promptProfile", "execution.autoAdvance", "execution.profile", "execution.image", "cost.maxRunUsd"] },
    { id: "general.update", titleKey: "web.settings.sec.general.update", descKey: "web.settings.sec.general.update.desc", keys: ["updater.enabled", "updater.autoInstall", "updater.intervalMs"] },
  ],
  model: [
    { id: "model.fallback", titleKey: "web.settings.sec.model.fallback", descKey: "web.settings.sec.model.fallback.desc", keys: ["provider.fallback"] },
    { id: "model.tuning", titleKey: "web.settings.sec.model.tuning", descKey: "web.settings.sec.model.tuning.desc", keys: ["provider.maxCompletionTokens", "modelLoad.autoLoad", "modelLoad.flashAttention", "modelLoad.evalBatchSize", "modelLoad.offloadKvCacheToGpu"] },
    { id: "model.capabilities", titleKey: "web.settings.sec.model.capabilities", descKey: "web.settings.sec.model.capabilities.desc", keys: ["modelCapabilities"] },
  ],
  context: [
    { id: "context.window", titleKey: "web.settings.sec.context.window", descKey: "web.settings.sec.context.window.desc", keys: ["contextWindow", "contextAuto", "contextBudget.systemPrompt", "contextBudget.responseReserve"] },
    { id: "context.compaction", titleKey: "web.settings.sec.context.compaction", descKey: "web.settings.sec.context.compaction.desc", keys: ["contextBudget.compactionThreshold", "contextBudget.compactionMinLoad", "contextBudget.policy", "contextBudget.compactionSummary", "contextBudget.overflowCooldown", "contextBudget.toolResultKeep", "contextBudget.toolDigest", "contextBudget.admitMaxTokens", "contextBudget.notesPath", "contextBudget.ledgerMax", "contextBudget.calibrationWarmup", "contextBudget.ratioFloor"] },
    { id: "context.instructions", titleKey: "web.settings.sec.context.instructions", descKey: "web.settings.sec.context.instructions.desc", keys: ["instructions.summarize", "instructions.sources", "instructions.fallback"] },
    { id: "context.indexer", titleKey: "web.settings.sec.context.indexer", descKey: "web.settings.sec.context.indexer.desc", keys: ["indexer.maxFiles", "indexer.respectGitignore", "indexer.mapTokenBudget"] },
    { id: "context.log", titleKey: "web.settings.sec.context.log", descKey: "web.settings.sec.context.log.desc", keys: ["contextLog.enabled", "contextLog.redact"] },
    { id: "context.experimental", titleKey: "web.settings.sec.context.experimental", descKey: "web.settings.sec.context.experimental.desc", keys: ["experimental.contextEditing"] },
  ],
  reasoning: [
    { id: "reasoning.display", titleKey: "web.settings.sec.reasoning.display", master: true, keys: ["showReasoning"] },
    { id: "reasoning.effort", titleKey: "web.settings.sec.reasoning.effort", descKey: "web.settings.sec.reasoning.effort.desc", keys: ["reasoning.mode", "reasoning.min", "reasoning.max", "reasoning.baseline", "reasoning.overrideCooldown"] },
  ],
  memory: [
    { id: "memory.rules", titleKey: "web.settings.sec.memory.rules", descKey: "web.settings.sec.memory.rules.desc", keys: ["memory.validator", "memory.validator.minChars", "memory.validator.minWords", "memory.validator.similarityThreshold", "memory.retentionDays"] },
  ],
  agent: [
    { id: "agent.experts", titleKey: "web.settings.sec.agent.experts", descKey: "web.settings.sec.agent.experts.desc", keys: ["experts"] },
    { id: "agent.critic", titleKey: "web.settings.sec.agent.critic", master: true, keys: ["critic.enabled"] },
    { id: "agent.critic.tuning", titleKey: "web.settings.sec.agent.critic.tuning", descKey: "web.settings.sec.agent.critic.tuning.desc", keys: ["critic.model", "critic.provider", "critic.tools", "critic.maxCalls", "critic.maxRepairCycles", "critic.timeoutMs", "critic.maxTokens"] },
    { id: "agent.decision", titleKey: "web.settings.sec.agent.decision", descKey: "web.settings.sec.agent.decision.desc", master: true, keys: ["decision.enabled"] },
    { id: "agent.decision.tuning", titleKey: "web.settings.sec.agent.decision.tuning", descKey: "web.settings.sec.agent.decision.tuning.desc", keys: ["decision.provider", "decision.endpoint", "decision.apiKey", "decision.model", "decision.timeoutMs", "decision.minConfidence"] },
    { id: "agent.tools", titleKey: "web.settings.sec.agent.tools", descKey: "web.settings.sec.agent.tools.desc", keys: ["tools.enableOnDemand", "tools.defaultTags", "tools.grepEngine", "skills.budget", "skills.perSession", "changes.enabled", "changes.maxFileBytes", "changes.maxTotalBytes", "changes.maxRevisionsPerFile"] },
    { id: "agent.subagent", titleKey: "web.settings.sec.agent.subagent", descKey: "web.settings.sec.agent.subagent.desc", keys: ["subagent.resultMode", "subagent.maxSummaryChars", "subagent.maxParallelChunkQueries", "subagent.stableSystemPrompt", "subagent.timeoutMs", "subagent.maxDurationMs"] },
    { id: "agent.hallucination", titleKey: "web.settings.sec.agent.hallucination", descKey: "web.settings.sec.agent.hallucination.desc", keys: ["hallucination.judge.enabled"] },
  ],
  network: [
    { id: "network.web", titleKey: "web.settings.sec.network.web", descKey: "web.settings.sec.network.web.desc", master: true, keys: ["webSearch.enabled", "webSearch.provider", "webSearch.apiKey", "webSearch.baseUrl", "webSearch.images", "webSearch.maxImages"] },
    { id: "network.error", titleKey: "web.settings.sec.network.error", descKey: "web.settings.sec.network.error.desc", keys: ["errorWebSearch.enabled", "errorWebSearch.threshold", "errorWebSearch.maxResults", "errorWebSearch.maxQueryChars", "errorWebSearch.maxSearchesPerSession", "errorWebSearch.requestTimeoutMs"] },
  ],
  service: [
    { id: "network.service", titleKey: "web.settings.sec.network.service", descKey: "web.settings.sec.network.service.desc", keys: ["service.port", "service.host", "service.token", "service.tenant", "service.authz.enforce", "service.resultRetentionDays", "service.idempotencyTtlHours", "service.syncWaitMs", "service.maxQueueLength", "service.detachedTurnGraceMs", "service.callbackTimeoutMs", "service.webhookSecret", "service.webhookAllowHttp", "service.tls.cert", "service.tls.key", "service.tls.terminatedByProxy"] },
  ],
  browser: [
    { id: "browser.main", titleKey: "web.settings.sec.browser.main", keys: ["browser.enabled", "browser.headless"] },
    { id: "browser.limits", titleKey: "web.settings.sec.browser.limits", descKey: "web.settings.sec.browser.limits.desc", keys: ["browser.maxElements", "browser.maxContentChars", "browser.maxConsoleEntries", "browser.maxConsoleLineChars"] },
    { id: "browser.viewport", titleKey: "web.settings.sec.browser.viewport", keys: ["browser.viewportWidth", "browser.viewportHeight", "browser.navigationTimeout"] },
  ],
  sessions: [
    { id: "sessions.main", titleKey: "web.settings.sec.sessions.main", descKey: "web.settings.sec.sessions.main.desc", keys: ["session.autoSave", "session.autoName", "session.maxSessions", "session.isolateMemory"] },
    { id: "sessions.isolation", titleKey: "web.settings.sec.sessions.isolation", descKey: "web.settings.sec.sessions.isolation.desc", keys: ["sessionIsolation.enabled", "sessionIsolation.isolateTempFiles"] },
  ],
  ui: [
    { id: "ui.chat", titleKey: "web.settings.sec.ui.chat", descKey: "web.settings.sec.ui.chat.desc", keys: ["ui.fontSize", "ui.activityRail", "ui.spinner", "ui.showContextStats", "ui.showCompaction", "ui.collapseSteps", "ui.draftMode"] },
    { id: "ui.sounds", titleKey: "web.settings.sec.ui.sounds", descKey: "web.settings.sec.ui.sounds.desc", keys: ["ui.sounds.enabled", "ui.sounds.done", "ui.sounds.question", "ui.sounds.failed", "ui.sounds.volume"] },
    { id: "ui.media", titleKey: "web.settings.sec.ui.media", descKey: "web.settings.sec.ui.media.desc", master: true, keys: ["media.enabled", "media.capture.enabled", "media.capture.device", "media.pollMs"] },
    { id: "ui.images", titleKey: "web.settings.sec.ui.images", descKey: "web.settings.sec.ui.images.desc", keys: ["images.maxCount", "images.maxBytes"] },
  ],
  security: [
    { id: "security.master", titleKey: "web.settings.sec.security.master", descKey: "web.settings.sec.security.master.desc", master: true, keys: ["security.enabled", "security.bash.enabled", "security.network.enabled"] },
    { id: "security.switches", titleKey: "web.settings.sec.security.switches", descKey: "web.settings.sec.security.switches.desc", keys: ["security.bash.blockDangerousFlags", "security.paths.enabled", "security.contentScan.enabled", "security.sessionEncryption.enabled"] },
    { id: "security.limits", titleKey: "web.settings.sec.security.limits", descKey: "web.settings.sec.security.limits.desc", keys: ["security.maxRecursionDepth", "security.maxFileOperations", "security.rateLimits.maxRequestsPerMinute", "security.rateLimits.maxParallelTasks", "security.network.requestTimeout", "security.network.maxResponseSize"] },
    { id: "security.bash", titleKey: "web.settings.sec.security.bash", descKey: "web.settings.sec.security.bash.desc", keys: ["security.bash.blacklist", "security.bash.whitelist", "security.bash.dangerousFlags", "security.bash.dangerousOperators"] },
    { id: "security.paths", titleKey: "web.settings.sec.security.paths", descKey: "web.settings.sec.security.paths.desc", keys: ["security.paths.denied", "security.paths.allowed"] },
    { id: "security.network", titleKey: "web.settings.sec.security.network", descKey: "web.settings.sec.security.network.desc", keys: ["security.network.deniedDomains", "security.network.allowedDomains", "security.network.allowedHosts", "security.network.allowPrivateOutbound", "security.network.allowLoopback"] },
    { id: "security.scan", titleKey: "web.settings.sec.security.scan", descKey: "web.settings.sec.security.scan.desc", keys: ["security.contentScan.dangerousPatterns"] },
    { id: "security.audit", titleKey: "web.settings.sec.security.audit", descKey: "web.settings.sec.security.audit.desc", keys: ["security.auditNotifier.enabled", "security.auditNotifier.filePath", "security.auditNotifier.webhookUrl", "security.auditNotifier.webhookTimeout", "security.auditNotifier.minSeverity", "security.auditNotifier.maxRetries", "security.auditNotifier.eventTypes"] },
    { id: "security.approvals", titleKey: "web.settings.sec.security.approvals", descKey: "web.settings.sec.security.approvals.desc", keys: ["hitl.killSwitch", "hitl.autoApproveLow", "compliance.enabled", "compliance.retentionDays"] },
    { id: "security.encryption", titleKey: "web.settings.sec.security.encryption", descKey: "web.settings.sec.security.encryption.desc", keys: ["security.sessionEncryption.encryptHistory", "security.sessionEncryption.encryptSessionLog", "security.sessionEncryption.keyPath"] },
    { id: "security.dataPolicy", titleKey: "web.settings.sec.security.dataPolicy", descKey: "web.settings.sec.security.dataPolicy.desc", keys: ["security.dataPolicy.enabled", "security.dataPolicy.pathMode", "security.dataPolicy.pseudonymize", "security.dataPolicy.failClosed", "security.dataPolicy.minConfidence", "security.dataPolicy.trustedHosts"] },
    { id: "security.dlp.provider", titleKey: "web.settings.sec.security.dlp.provider", descKey: "web.settings.sec.security.dlp.provider.desc", keys: ["security.dataPolicy.egress.paths", "security.dataPolicy.egress.machine", "security.dataPolicy.egress.env", "security.dataPolicy.egress.pii", "security.dataPolicy.egress.fileContent", "security.dataPolicy.egress.secrets", "security.dataPolicy.allowImagesToExternal", "security.dataPolicy.providerBlockGlobs"] },
    { id: "security.dlp.clients", titleKey: "web.settings.sec.security.dlp.clients", descKey: "web.settings.sec.security.dlp.clients.desc", keys: ["security.dataPolicy.trustLocalClients", "security.dataPolicy.apiHiddenGlobs"] },
    { id: "security.dlp.rules", titleKey: "web.settings.sec.security.dlp.rules", descKey: "web.settings.sec.security.dlp.rules.desc", keys: ["security.dataPolicy.mode", "security.dataPolicy.classActions", "security.dataPolicy.confidenceOverrides", "security.dataPolicy.responseScan", "security.dataPolicy.responseClasses", "security.dataPolicy.sensitiveFields", "security.dataPolicy.secretFields", "security.dataPolicy.sensitiveTerms", "security.dataPolicy.customRules"] },
  ],
  advanced: [
    { id: "advanced.diagnostics", titleKey: "web.settings.sec.advanced.diagnostics", descKey: "web.settings.sec.advanced.diagnostics.desc", keys: ["logLevel"] },
    { id: "advanced.retry", titleKey: "web.settings.sec.advanced.retry", descKey: "web.settings.sec.advanced.retry.desc", keys: ["retry.maxRetries", "retry.baseDelay", "retry.maxDelay", "retry.maxStreamRetries", "retry.noDataTimeoutMs"] },
    { id: "advanced.service", titleKey: "web.settings.sec.advanced.service", descKey: "web.settings.sec.advanced.service.desc", keys: ["pricing.enabled", "pricing.overrides", "otel.enabled", "otel.endpoint", "otel.serviceName"] },
    { id: "advanced.plugins", titleKey: "web.settings.sec.advanced.plugins", descKey: "web.settings.sec.advanced.plugins.desc", keys: ["plugins.disabled", "plugins.scheduler.enabled", "plugins.scheduler.maxJobs", "plugins.scheduler.minIntervalMs", "plugins.scheduler.maxModelCallsPerRun", "plugins.scheduler.maxModelCallsPerHour", "plugins.scheduler.lockStaleMs"] },
  ],
  plugins: [
    { id: "plugins.loader", titleKey: "web.settings.sec.plugins.loader", descKey: "web.settings.sec.plugins.loader.desc", keys: ["plugins.maxDrafts"] },
    { id: "plugins.lsp", titleKey: "web.settings.sec.plugins.lsp", descKey: "web.settings.sec.plugins.lsp.desc", keys: ["lsp.enabled", "lsp.offline", "lsp.typescriptEngine"] },
  ],
};

/**
 * Edition adapter (W-BC2): panels allowed for the active edition. `null` keeps
 * every panel, so the default path is unchanged. The server-side resolver owns
 * the list; the UI only applies it (BC4). Пустой/битый список — fail closed.
 */
export function filterPanelSections(allowed: readonly string[] | null | undefined): Record<string, Dict[]> {
  if (allowed == null) return PANEL_SECTIONS;
  const keep = Array.isArray(allowed) ? new Set(allowed) : new Set<string>();
  return Object.fromEntries(
    Object.entries(PANEL_SECTIONS).filter(([panel]) => keep.has(panel)),
  );
}

/** Flat `key -> panelId` index (search + "where does this setting live"). */
export function keyToPanel(table: Record<string, Dict[]> = PANEL_SECTIONS): Map<string, string> {
  const map = new Map<string, string>();
  for (const [panel, sections] of Object.entries(table)) {
    for (const section of sections) {
      for (const key of section.keys) map.set(key, panel);
    }
  }
  return map;
}
