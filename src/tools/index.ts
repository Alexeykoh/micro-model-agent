/** Точка сборки каталога тулов: импорты, реэкспорты, регистрация. */
import { ToolRegistry } from "./registry";
import { ToolExecutor } from "./executor";
import { registerOwnedTools } from "../core/module-host";
import { selectByName } from "../core/build/sets";
import type {
  ToolDefinition,
  ToolContext,
  ToolResult,
  ToolCall,
  PluginHook,
  PluginManager,
} from "./types";
import { readFileTool } from "./read-file";
import { writeFileTool } from "./write-file";
import { appendFileTool } from "./append-file";
import { editFileTool } from "./edit-file";
import { patchFileTool } from "./patch-file";
import { globTool } from "./glob-tool";
import { grepTool } from "./grep-tool";
import { listDirTool } from "./list-dir";
import { createDirTool } from "./create-dir";
import { deleteFileTool } from "./delete-file";
import { moveFileTool } from "./move-file";
import { fileInfoTool } from "./file-info";
import { listFileChangesTool } from "./list-file-changes";
import { restoreFileTool } from "./restore-file";
import { bashTool } from "./bash";
import { gitTool } from "./git";
import { processListTool } from "./process-list";
import { processLogTool } from "./process-log";
import { processKillTool } from "./process-kill";
import { processWaitTool } from "./process-wait";
import { subagentTool, subagentToolWithExperts } from "./subagent";
import { subagentListTool } from "./subagent-list";
import { subagentStopTool } from "./subagent-stop";
import { chunkQueryTool } from "./chunk-query";
import { scanCorpusTool } from "./scan-corpus";
import { webSearchTool } from "./web-search";
import { webFetchTool } from "./web-fetch";
import { evidenceQueryTool } from "./evidence-query";
import { webBrowseTool } from "./web-browse";
import { downloadFileTool } from "./download-file";
// question/approve — основной набор: question покрывает выбор + свободный
// текст (с pre-check памяти), approve — явное Yes/No (reject даёт success:false,
// и цикл трактует это как сигнал сбоя, а не текст ответа).
import { questionTool } from "./question";
import { approveTool } from "./approve";
import { createLoadSkillTool } from "./load-skill";
import { createUnloadSkillTool } from "./unload-skill";
import { pipelineRunTool } from "./pipeline-run";
import { mcpCallTool } from "./mcp-call";
import { searchHistoryTool } from "./search-history";
import { rememberTool } from "./remember";
import { recallTool } from "./recall";
import { meetDoneTool } from "./meet-done";
import { createBrowserTool } from "./browser";
import { attachImageTool } from "./attach-image";
import { defineCapabilityTool } from "./define-capability";
import { enableToolsTool } from "./enable-tools";
import { jevDecideTool } from "./jev-decide";
import { sessionInfoTool } from "./session-info";
import { contextTool } from "./context";
import type { SkillsModule } from "../modules/skills/module";

export { ToolRegistry, ToolExecutor };
export { filterToolsByTags } from "./filter-tools";
export type { ToolDefinition, ToolContext, ToolResult, ToolCall, PluginHook, PluginManager };
export {
  readFileTool,
  writeFileTool,
  appendFileTool,
  editFileTool,
  patchFileTool,
  globTool,
  grepTool,
  listDirTool,
  createDirTool,
  deleteFileTool,
  moveFileTool,
  fileInfoTool,
  listFileChangesTool,
  restoreFileTool,
  bashTool,
  gitTool,
  subagentTool,
  subagentListTool,
  subagentStopTool,
  chunkQueryTool,
  scanCorpusTool,
  processListTool,
  processLogTool,
  processKillTool,
  processWaitTool,
  webSearchTool,
  webFetchTool,
  evidenceQueryTool,
  webBrowseTool,
  downloadFileTool,
  createLoadSkillTool,
  createUnloadSkillTool,
  pipelineRunTool,
  mcpCallTool,
  searchHistoryTool,
  rememberTool,
  recallTool,
  meetDoneTool,
  createBrowserTool,
  attachImageTool,
  enableToolsTool,
  sessionInfoTool,
  questionTool,
  approveTool,
};

/**
 * Регистрирует все тулы; опционально — on-demand тул и скиллы.
 * `opts.tools` — разрешённый edition-набор (W-BC2): без него фильтра нет
 * (дефолтный путь байтово прежний), с ним состав задаёт единый резолвер.
 */
export function registerAllTools(
  registry: ToolRegistry,
  skillsModule?: SkillsModule,
  opts?: { enableOnDemand?: boolean; expertTags?: string[]; tools?: readonly string[] },
): void {
  const tools: ToolDefinition[] = [
    readFileTool,
    writeFileTool,
    appendFileTool,
    editFileTool,
    patchFileTool,
    globTool,
    grepTool,
    listDirTool,
    createDirTool,
    deleteFileTool,
    moveFileTool,
    fileInfoTool,
    listFileChangesTool,
    restoreFileTool,
    bashTool,
    gitTool,
    subagentTool,
    subagentListTool,
    subagentStopTool,
    chunkQueryTool,
    scanCorpusTool,
    processListTool,
    processLogTool,
    processKillTool,
    processWaitTool,
    webSearchTool,
    webFetchTool,
    evidenceQueryTool,
    webBrowseTool,
    downloadFileTool,
    pipelineRunTool,
    mcpCallTool,
    searchHistoryTool,
    attachImageTool,
    sessionInfoTool,
    // Экспериментальный: виден только при `experimental.contextEditing` (гейт в
    // `ToolExecutor.selectForLLM`), не `alwaysOn`, в сабагентов не протекает.
    contextTool,
    meetDoneTool,
    defineCapabilityTool,
    questionTool,
    approveTool,
    jevDecideTool,
  ];

  // On-demand активация — дефолт. При явном enableOnDemand:false тул не
  // регистрируется вовсе — с пустым defaultTags это legacy-режим «все тулы».
  if (opts?.enableOnDemand !== false) {
    tools.push(enableToolsTool);
  }

  // `load_skill` / `unload_skill` — только если скиллы вообще есть (аудит §2.7):
  // пустой каталог не должен оставлять модели инструмент вхолостую. Оба тула
  // делят тег `core`, поэтому становятся видимыми вместе.
  if (skillsModule?.hasAny()) {
    tools.push(createLoadSkillTool(skillsModule), createUnloadSkillTool(skillsModule));
  }

  // Список `expert_tag` известен только bootstrap-у (config.experts): без него
  // схема молчит и модель угадывает тег по имени скилла (дефект D5).
  if (opts?.expertTags?.length) {
    const idx = tools.indexOf(subagentTool);
    tools[idx] = subagentToolWithExperts(opts.expertTags);
  }

  // Набор edition (W-BC2): резолвер уже проверил имена fail closed; здесь —
  // только фильтрация. Без `opts.tools` состав не меняется (паритет).
  const selected = selectByName(tools, opts?.tools);

  // Встроенные тулы ядра (INV-1/2): один общий владелец `core`; запись — через
  // единственную точку `registerOwnedTools` (ModuleHost).
  registerOwnedTools(
    registry,
    selected.map((tool) => ({ tool, owner: "core" })),
  );
}
