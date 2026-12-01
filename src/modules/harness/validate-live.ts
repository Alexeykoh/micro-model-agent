// Проверки живой сборки: конфиг, system prompt, блоки и схемы тулов (H18.4, §8).
import {
  check,
  issue,
  REQUIRED_CONFIG_KEYS,
  unavailable,
  type HarnessCheck,
  type HarnessIssue,
  type HarnessValidateInput,
} from "./validate-types";

/** Конфиг загружен и обязательные ключи не пусты. */
function configChecks(input: HarnessValidateInput): HarnessCheck[] {
  const config = input.config;
  if (config === undefined) {
    return [
      unavailable("config.loads", "error", "config unavailable", "cli.harness.validate.detail_config_unavailable"),
      unavailable("config.keys", "error", "config unavailable", "cli.harness.validate.detail_config_unavailable"),
    ];
  }
  const provider = (config.provider ?? "").trim();
  const model = (config.model ?? "").trim();
  const loads = check(
    "config.loads",
    "error",
    provider !== "" && model !== ""
      ? []
      : [
          issue(
            "config",
            undefined,
            "provider and model must be set",
            "run `mma setup` or set provider.active/model",
            "cli.harness.validate.fix_config_missing",
            "cli.harness.validate.fix_config_set",
          ),
        ],
    provider !== "" && model !== "" ? `provider ${provider}, model ${model}` : "provider or model is empty",
    provider !== "" && model !== ""
      ? "cli.harness.validate.detail_config_ok"
      : "cli.harness.validate.detail_config_missing",
    { provider: provider || "?", model: model || "?" },
  );

  const keyIssues: HarnessIssue[] = [];
  let requiredMissing = false;
  for (const key of config.keys) {
    const required = key.required ?? REQUIRED_CONFIG_KEYS.has(key.key);
    const missing = key.value === undefined || key.value === null;
    const emptyRequired = required && typeof key.value === "string" && key.value.trim() === "";
    if (!missing && !emptyRequired) continue;
    if (required) requiredMissing = true;
    keyIssues.push(
      issue(
        "config",
        undefined,
        `${key.key} has no value`,
        required ? "set a non-empty value" : "set the key or remove it from the registry",
        required ? "cli.harness.validate.fix_required_key" : "cli.harness.validate.fix_empty_key",
        required ? "cli.harness.validate.fix_set_value" : "cli.harness.validate.fix_check_default",
        { key: key.key },
      ),
    );
  }
  const keys = check(
    "config.keys",
    requiredMissing ? "error" : "warn",
    keyIssues,
    `${config.keys.length} registry keys checked`,
    "cli.harness.validate.detail_config_keys",
    { count: config.keys.length },
  );
  return [loads, keys];
}

/** System prompt собирается и влезает в бюджет. */
function systemChecks(input: HarnessValidateInput): HarnessCheck[] {
  const system = input.system;
  if (system === undefined) {
    return [
      unavailable("system.builds", "error", "system prompt unavailable", "cli.harness.validate.detail_system_unavailable"),
      unavailable("system.budget", "error", "system prompt unavailable", "cli.harness.validate.detail_system_unavailable"),
    ];
  }
  const builds = check(
    "system.builds",
    "error",
    system.text.trim() === ""
      ? [
          issue(
            "system",
            undefined,
            "system prompt is empty",
            "check prompt blocks and the context manager",
            "cli.harness.validate.fix_system_empty",
            "cli.harness.validate.fix_system_blocks",
          ),
        ]
      : [],
    `builds: ${system.tokenCount}/${system.budget} tokens, ${system.blocks?.length ?? 0} blocks`,
    "cli.harness.validate.detail_system_builds",
    { tokens: system.tokenCount, budget: system.budget, blocks: system.blocks?.length ?? 0 },
  );
  const over = system.tokenCount > system.budget;
  const budget = check(
    "system.budget",
    "error",
    over
      ? [
          issue(
            "system",
            undefined,
            `system prompt ${system.tokenCount} tokens exceeds budget ${system.budget}`,
            "raise contextWindow or lower the system share",
            "cli.harness.validate.fix_system_budget",
            "cli.harness.validate.fix_raise_context",
            { tokens: system.tokenCount, budget: system.budget },
          ),
        ]
      : [],
    `${system.tokenCount}/${system.budget} tokens`,
    "cli.harness.validate.detail_system_budget",
    { tokens: system.tokenCount, budget: system.budget },
  );
  return [builds, budget];
}

/** Essential-блоки не выброшены, необязательные — предупреждение (§8). */
function blockChecks(input: HarnessValidateInput): HarnessCheck[] {
  const blocks = input.system?.blocks;
  if (blocks === undefined) {
    return [
      unavailable("blocks.essential", "error", "block breakdown unavailable", "cli.harness.validate.detail_blocks_unavailable"),
      unavailable("blocks.excluded", "warn", "block breakdown unavailable", "cli.harness.validate.detail_blocks_unavailable"),
    ];
  }
  const flagged = blocks.filter((block) => block.essential !== undefined);
  const essentialIssues = flagged
    .filter((block) => block.essential === true && !block.included)
    .map((block) =>
      issue(
        "system",
        undefined,
        `essential block excluded: ${block.label}`,
        "raise the system budget or shrink the block",
        "cli.harness.validate.fix_essential_excluded",
        "cli.harness.validate.fix_raise_context",
        { label: block.label },
      ),
    );
  const essential =
    flagged.length === 0
      ? unavailable("blocks.essential", "error", "essential flags unavailable", "cli.harness.validate.detail_essential_unavailable")
      : check(
          "blocks.essential",
          "error",
          essentialIssues,
          `${flagged.length} essential blocks`,
          "cli.harness.validate.detail_essential_ok",
          { count: flagged.length },
        );
  const excluded = blocks.filter((block) => !block.included);
  const byBudget = check(
    "blocks.excluded",
    "warn",
    excluded.map((block) =>
      issue(
        "system",
        undefined,
        `block excluded: ${block.label}`,
        "raise the system budget or shrink the block",
        "cli.harness.validate.fix_block_excluded",
        "cli.harness.validate.fix_raise_context",
        { label: block.label },
      ),
    ),
    `${excluded.length} excluded`,
    "cli.harness.validate.detail_blocks_excluded",
    { count: excluded.length },
  );
  return [essential, byBudget];
}

/** Схемы тулов: уникальные имена, непустой набор, полные описания. */
function toolChecks(input: HarnessValidateInput): HarnessCheck[] {
  const tools = input.tools;
  if (tools === undefined) {
    return [
      unavailable("tools.unique", "error", "tool schemas unavailable", "cli.harness.validate.detail_tools_unavailable"),
      unavailable("tools.empty", "error", "tool schemas unavailable", "cli.harness.validate.detail_tools_unavailable"),
      unavailable("tools.schema", "warn", "tool schemas unavailable", "cli.harness.validate.detail_tools_unavailable"),
    ];
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) duplicates.add(tool.name);
    seen.add(tool.name);
  }
  const unique = check(
    "tools.unique",
    "error",
    [...duplicates].map((name) =>
      issue(
        "tools",
        undefined,
        `duplicate tool name: ${name}`,
        "remove the duplicate registration",
        "cli.harness.validate.fix_duplicate_tool",
        "cli.harness.validate.fix_remove_duplicate",
        { name },
      ),
    ),
    `${seen.size} unique`,
    "cli.harness.validate.detail_tools_unique",
    { count: seen.size },
  );
  const empty = check(
    "tools.empty",
    "error",
    tools.length === 0
      ? [
          issue(
            "tools",
            undefined,
            "no tool schemas",
            "check the active tags and the tool registry",
            "cli.harness.validate.fix_tools_empty",
            "cli.harness.validate.fix_check_tags",
          ),
        ]
      : [],
    `${tools.length} schemas`,
    "cli.harness.validate.detail_tools_count",
    { count: tools.length },
  );
  const schemaIssues: HarnessIssue[] = [];
  for (const tool of tools) {
    if ((tool.description ?? "").trim() === "") {
      schemaIssues.push(
        issue(
          "tools",
          undefined,
          `${tool.name}: description missing`,
          "add a non-empty description",
          "cli.harness.validate.fix_tool_description",
          "cli.harness.validate.fix_tool_schema",
          { name: tool.name },
        ),
      );
    }
    if (tool.parameters === undefined || tool.parameters === null) {
      schemaIssues.push(
        issue(
          "tools",
          undefined,
          `${tool.name}: parameters missing`,
          "declare a parameters schema",
          "cli.harness.validate.fix_tool_parameters",
          "cli.harness.validate.fix_tool_schema",
          { name: tool.name },
        ),
      );
    }
  }
  const incomplete = new Set(schemaIssues.map((entry) => entry.params?.name)).size;
  const schema = check(
    "tools.schema",
    "warn",
    schemaIssues,
    `${tools.length - incomplete}/${tools.length} complete`,
    "cli.harness.validate.detail_tools_schema",
    { count: tools.length, complete: tools.length - incomplete },
  );
  return [unique, empty, schema];
}

export { blockChecks, configChecks, systemChecks, toolChecks };
