// Человеческий вывод `mma harness show|diff` (H18.3, спека §5.1/§5.2).
//
// Построчно, без boxed-панелей и без имён системных тулов (STYLE.md). Все
// подписи — через `t()`; данные (`sha`, имена тулов/блоков, числа) — как есть.
import { pc } from "../ui/colors";
import type {
  HarnessBlock,
  HarnessTool,
  HarnessView,
  HarnessWarning,
} from "../modules/harness";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Стабильные коды warnings → ключи текста (§4.5). */
const WARNING_TEXT: Record<string, string> = {
  no_llm_request: "cli.harness.warn_no_llm_request",
  no_blocks: "cli.harness.warn_no_blocks",
  system_clipped: "cli.harness.warn_system_clipped",
  request_may_be_subagent: "cli.harness.warn_request_may_be_subagent",
  skills_not_logged: "cli.harness.warn_skills_not_logged",
  memory_not_logged: "cli.harness.warn_memory_not_logged",
};

function warningText(warning: HarnessWarning, t: Translate): string {
  const key = WARNING_TEXT[warning.code];
  if (key) return t(key);
  return warning.detail ? `${warning.code}: ${warning.detail}` : warning.code;
}

function labelLine(field: string, body: string): string {
  return `${field.padEnd(8)} ${body}`;
}

function sourceDetail(view: HarnessView): string {
  if (view.source.kind === "live") return view.source.ts;
  return [view.source.sessionId, view.source.requestId, view.source.ts]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("  ");
}

function blockLines(blocks: readonly HarnessBlock[], t: Translate): string[] {
  return blocks.map(
    (block) =>
      `         ${block.label}  ${block.tokens}  ${block.priority}  ` +
      t(block.included ? "cli.harness.block_included" : "cli.harness.block_excluded"),
  );
}

function systemBody(view: HarnessView, t: Translate): string {
  const parts = [view.system.sha256, t("cli.harness.chars", { count: view.system.chars })];
  if (view.system.clipped) parts.push(t("cli.harness.clipped"));
  if (view.system.tokens !== undefined) {
    parts.push(
      view.system.budget !== undefined
        ? t("cli.harness.tokens", { tokens: view.system.tokens, budget: view.system.budget })
        : t("cli.harness.tokens_no_budget", { tokens: view.system.tokens }),
    );
  }
  parts.push(
    view.system.blocks !== null
      ? t("cli.harness.blocks_count", { count: view.system.blocks.length })
      : t("cli.harness.blocks_unknown"),
  );
  return parts.join("  ");
}

function toolsBody(view: HarnessView, t: Translate): string {
  const withParameters = view.tools.filter(
    (tool: HarnessTool) => tool.parametersSha256 !== undefined,
  ).length;
  return t("cli.harness.tools_line", { total: view.tools.length, parameters: withParameters });
}

function paramsBody(view: HarnessView, t: Translate): string | null {
  const params = view.params;
  if (!params) return null;
  const parts: string[] = [];
  if (params.model !== undefined) parts.push(t("cli.harness.param_model", { value: params.model }));
  if (params.stream === true) parts.push(t("cli.harness.param_stream"));
  if (params.maxTokens !== undefined) {
    parts.push(t("cli.harness.param_max_tokens", { value: params.maxTokens }));
  }
  if (params.temperature !== undefined) {
    parts.push(t("cli.harness.param_temperature", { value: params.temperature }));
  }
  if (params.reasoning !== undefined) {
    parts.push(t("cli.harness.param_reasoning", { value: params.reasoning }));
  }
  if (params.toolChoice !== undefined) {
    parts.push(t("cli.harness.param_tool_choice", { value: params.toolChoice }));
  }
  return parts.join(", ");
}

function skillsBody(view: HarnessView, t: Translate): string {
  if (view.coverage.skills === "none" || !view.skills) {
    return t("cli.harness.unknown_not_logged");
  }
  const names = view.skills.names ?? [];
  const shown = names.slice(0, 5).join(", ");
  const tail = names.length > 5 ? ", …" : "";
  return t("cli.harness.skills_line", {
    count: view.skills.available ?? names.length,
    names: `${shown}${tail}`,
  });
}

function memoryBody(view: HarnessView, t: Translate): string {
  if (view.coverage.memory === "none" || !view.memory) {
    return t("cli.harness.unknown_not_logged");
  }
  const files = (view.memory.files ?? [])
    .map((file) => t("cli.harness.memory_file", { name: file.name, bytes: file.bytes }))
    .join(", ");
  return t("cli.harness.memory_line", {
    preferences: view.memory.preferences ?? 0,
    files: files.length > 0 ? files : t("cli.harness.unknown"),
  });
}

function configBody(view: HarnessView, t: Translate): string {
  const config = view.config;
  if (view.coverage.config === "none" || !config) return t("cli.harness.unknown");
  const parts: string[] = [];
  if (config.provider !== undefined) {
    parts.push(t("cli.harness.config_model", { provider: config.provider, model: config.model ?? "?" }));
  } else if (config.model !== undefined) {
    parts.push(t("cli.harness.param_model", { value: config.model }));
  }
  if (config.contextWindow !== undefined) {
    parts.push(t("cli.harness.config_window", { value: config.contextWindow }));
  }
  if (config.promptProfile !== undefined) {
    parts.push(t("cli.harness.config_profile", { value: config.promptProfile }));
  }
  if (config.defaultTags !== undefined) {
    parts.push(t("cli.harness.config_tags", { tags: config.defaultTags.join(", ") }));
  }
  return parts.join(", ");
}

/** Строки `mma harness show` (§5.1). */
export function renderHarnessShow(view: HarnessView, t: Translate): string[] {
  const source =
    view.source.kind === "live" ? t("cli.harness.source_live") : t("cli.harness.source_session");
  const lines = [
    pc.dim(
      t("cli.harness.header", {
        label: t("cli.harness.label"),
        source,
        detail: sourceDetail(view),
      }),
    ),
    labelLine(t("cli.harness.field_system"), systemBody(view, t)),
    ...(view.system.blocks !== null ? blockLines(view.system.blocks, t) : []),
    labelLine(
      t("cli.harness.field_tools"),
      view.coverage.tools === "none" ? t("cli.harness.unknown") : toolsBody(view, t),
    ),
  ];

  const params = paramsBody(view, t);
  if (params !== null) lines.push(labelLine(t("cli.harness.field_params"), params));
  lines.push(labelLine(t("cli.harness.field_skills"), skillsBody(view, t)));
  lines.push(labelLine(t("cli.harness.field_memory"), memoryBody(view, t)));
  lines.push(labelLine(t("cli.harness.field_config"), configBody(view, t)));

  for (const warning of view.warnings) {
    lines.push(pc.yellow(t("cli.harness.warning", { text: warningText(warning, t) })));
  }
  return lines;
}
