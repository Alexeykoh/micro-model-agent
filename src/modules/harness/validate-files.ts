// Проверки AGENTS.md и памяти (H18.4): always-on бюджет, секреты, caps файлов
// и ссылки на отсутствующие файлы.
import { estimateTokens } from "../../llm/token-counter";
import { MAX_MEMORY_FILE_CHARS } from "../memory/store";
import {
  check,
  issue,
  unavailable,
  type HarnessCheck,
  type HarnessIssue,
  type HarnessValidateInput,
} from "./validate-types";
import { linkIssues, secretIssues } from "./validate-scan";

/** Метка блока инструкций в `getSystemPromptInfo().blocks`. */
function isAgentsBlock(label: string): boolean {
  return label.includes("agents-md") || label.startsWith("instructions");
}

function agentsMdChecks(input: HarnessValidateInput, exists: (path: string) => boolean): HarnessCheck[] {
  const agents = input.agentsMd;
  if (agents === undefined || agents.disabled === true) {
    return [
      unavailable(
        "agents-md.missing",
        "warn",
        agents?.disabled === true ? "instructions disabled" : "AGENTS.md unavailable",
        agents?.disabled === true ? "cli.harness.validate.detail_agents_disabled" : "cli.harness.validate.detail_agents_unavailable",
      ),
      unavailable("agents-md.budget", "error", "AGENTS.md unavailable", "cli.harness.validate.detail_agents_unavailable"),
      unavailable("agents-md.excluded", "error", "AGENTS.md unavailable", "cli.harness.validate.detail_agents_unavailable"),
      unavailable("agents-md.secrets", "error", "AGENTS.md unavailable", "cli.harness.validate.detail_agents_unavailable"),
      unavailable("agents-md.links", "error", "AGENTS.md unavailable", "cli.harness.validate.detail_agents_unavailable"),
    ];
  }

  const files = agents.files;
  const missing = check(
    "agents-md.missing",
    "warn",
    files.length === 0
      ? [
          issue(
            "AGENTS.md",
            undefined,
            "no project AGENTS.md found",
            "create AGENTS.md or pass --no-agents-md",
            "cli.harness.validate.fix_agents_missing",
            "cli.harness.validate.fix_create_agents",
          ),
        ]
      : [],
    `${files.length} instruction file(s)`,
    "cli.harness.validate.detail_agents_count",
    { count: files.length },
  );

  const budget = input.system?.budget;
  let tokens = 0;
  for (const file of files) tokens += estimateTokens(file.content);
  const budgetCheck =
    budget === undefined || files.length === 0
      ? unavailable("agents-md.budget", "error", "system budget unavailable", "cli.harness.validate.detail_agents_budget_unavailable")
      : check(
          "agents-md.budget",
          "error",
          tokens > budget
            ? [
                issue(
                  files[0].path,
                  1,
                  `AGENTS.md ${tokens} tokens exceeds system budget ${budget}`,
                  "shrink AGENTS.md or raise contextWindow / system share",
                  "cli.harness.validate.fix_agents_budget",
                  "cli.harness.validate.fix_raise_context",
                  { tokens, budget },
                ),
              ]
            : [],
          `${tokens}/${budget} tokens`,
          "cli.harness.validate.detail_agents_budget",
          { tokens, budget },
        );

  const blocks = input.system?.blocks;
  const agentsBlocks = (blocks ?? []).filter((block) => isAgentsBlock(block.label));
  const excludedCheck =
    blocks === undefined
      ? unavailable("agents-md.excluded", "error", "block breakdown unavailable", "cli.harness.validate.detail_blocks_unavailable")
      : check(
          "agents-md.excluded",
          "error",
          agentsBlocks
            .filter((block) => !block.included)
            .map((block) =>
              issue(
                files[0]?.path ?? "AGENTS.md",
                1,
                `instructions excluded from the prompt: ${block.label}`,
                "raise the system budget or shrink AGENTS.md",
                "cli.harness.validate.fix_agents_excluded",
                "cli.harness.validate.fix_raise_context",
                { label: block.label },
              ),
            ),
          `${agentsBlocks.length} instruction block(s)`,
          "cli.harness.validate.detail_agents_blocks",
          { count: agentsBlocks.length },
        );

  const secrets: HarnessIssue[] = [];
  const links: HarnessIssue[] = [];
  for (const file of files) {
    secrets.push(...secretIssues(file.path, file.content));
    links.push(...linkIssues(file.path, file.content, input.baseDir, exists));
  }
  return [
    missing,
    budgetCheck,
    excludedCheck,
    check("agents-md.secrets", "error", secrets, `${files.length} files scanned`, "cli.harness.validate.detail_agents_secrets", { count: files.length }),
    check("agents-md.links", "error", links, `${files.length} files scanned`, "cli.harness.validate.detail_agents_links", { count: files.length }),
  ];
}

function memoryChecks(input: HarnessValidateInput): HarnessCheck[] {
  const memory = input.memory;
  if (memory === undefined) {
    return [
      unavailable("memory.readable", "warn", "memory unavailable", "cli.harness.validate.detail_memory_unavailable"),
      unavailable("memory.cap", "error", "memory unavailable", "cli.harness.validate.detail_memory_unavailable"),
      unavailable("memory.secrets", "error", "memory unavailable", "cli.harness.validate.detail_memory_unavailable"),
    ];
  }
  const readable = check(
    "memory.readable",
    "warn",
    memory
      .filter((file) => !file.readable)
      .map((file) =>
        issue(
          file.path ?? file.name,
          undefined,
          `memory file is not readable: ${file.cause ?? "unknown"}`,
          "fix permissions or recreate the memory file",
          "cli.harness.validate.fix_memory_readable",
          "cli.harness.validate.fix_memory_permissions",
          { name: file.name, cause: file.cause ?? "unknown" },
        ),
      ),
    `${memory.filter((file) => file.readable).length}/${memory.length} readable`,
    "cli.harness.validate.detail_memory_readable",
    { count: memory.length },
  );
  const cap = check(
    "memory.cap",
    "error",
    memory
      .filter((file) => file.chars > MAX_MEMORY_FILE_CHARS)
      .map((file) =>
        issue(
          file.path ?? file.name,
          1,
          `${file.name}: ${file.chars} chars exceeds cap ${MAX_MEMORY_FILE_CHARS}`,
          "trim the file; memory is append-only and trims itself on write",
          "cli.harness.validate.fix_memory_cap",
          "cli.harness.validate.fix_trim_memory",
          { name: file.name, chars: file.chars, cap: MAX_MEMORY_FILE_CHARS },
        ),
      ),
    `${memory.length} files under ${MAX_MEMORY_FILE_CHARS} chars`,
    "cli.harness.validate.detail_memory_cap",
    { count: memory.length, cap: MAX_MEMORY_FILE_CHARS },
  );
  const secrets: HarnessIssue[] = [];
  for (const file of memory) {
    if (file.content === undefined) continue;
    secrets.push(...secretIssues(file.path ?? file.name, file.content));
  }
  return [
    readable,
    cap,
    check("memory.secrets", "error", secrets, `${memory.length} files scanned`, "cli.harness.validate.detail_memory_secrets", { count: memory.length }),
  ];
}

export { agentsMdChecks, memoryChecks };
