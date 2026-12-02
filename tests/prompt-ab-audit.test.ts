import { describe, expect, it } from "vitest";
import { estimateTokens } from "../src/llm/token-counter";
import { buildBashDescription } from "../src/tools/bash-description";
import { questionTool } from "../src/tools/question";

/**
 * A/B-аудит описаний тулов из сессии ses_mx30t8rm_icsozigrzeatuscj.
 * Кандидат — компактные версии, сохраняющие поведенческие якоря
 * (интерактивные кнопки, memory pre-check, cmd.exe, background-семантика).
 */
/** Исходные (baseline) описания из сессии ses_mx30t8rm_icsozigrzeatuscj. */
const QUESTION_BASELINE = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- When "custom" is enabled (default), a "Type your own answer" option is added automatically; don't include "Other" or catch-all options
- Answers are returned as arrays of labels; set "multiple": true to allow selecting more than one
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label
- Execution blocks until the user answers every question
- Omit "options" for a free-text question
- Never ask choice questions as a plain-text list in your reply — always call
  this tool (it renders interactive buttons and blocks until answered).
  When the user asks for a Q&A session with options, use this tool for every
  question, not chat text
- Before asking, the tool checks agent memory itself: questions memory
  already answers are skipped (reported back, not asked) — never ask what
  is already known
- Answers live only in the current session; nothing is written to memory.
  Call "remember" separately to persist something, and only when asked to
- At most 3 unknown questions are asked per call; keep batches small`;

const BASH_BASELINE_WIN =
  "Execute a shell command and return its output. Use for running tests, build, git, and shell operations. " +
  "Commands that are still running after a few seconds are automatically moved to the background and return a " +
  "process id — follow it with the process tools (when the shell tool set is off, enable it with `enable_tools shell`). " +
  "For a finite background task prefer a single blocking wait over polling or sleeping (never use ping/timeout/sleep as a delay). " +
  "Set background=true to return a process id immediately for commands you know are long-running (dev servers, watchers, " +
  "scaffolding such as create-next-app/create-vite/shadcn init, and package installs such as npm install/bun install). " +
  "For scaffolding, never run create-next-app directly in a non-empty directory and never re-run the same scaffold command with just a version-flag change: check the help once, then run one command and wait for it to finish." +
  "\n\nWindows notes: the shell is cmd.exe — PowerShell cmdlets (Write-Host, Get-Content, Select-String, Out-File) " +
  "and bash heredocs (cat << EOF) do NOT work there. Use the read_file/write_file tools instead of cat/echo " +
  "redirection. Chaining and shell operators (| > >> ; &&) are blocked — run one plain command per tool call.";

const QUESTION_CANDIDATE = `Ask the user via interactive buttons for preferences, clarifications, decisions or choices — never as a plain-text list in chat. Omit \`options\` for free text; set \`multiple: true\` to allow several; \`custom\` (default) adds "Type your own answer" automatically — never add "Other". Put a recommended option first with "(Recommended)". Max 3 questions per call. The tool skips questions memory already answers; answers live only in this session (use "remember" only on request).`;

const BASH_BASE_CANDIDATE =
  "Execute a shell command and return its output (tests, build, git, ops). Long commands auto-background with a pid — follow with process tools (`enable_tools shell` if hidden); prefer one blocking wait over polling or sleeping (never use ping/timeout/sleep as a delay). Set background=true up front for servers, watchers and installs.";

const BASH_WINDOWS_CANDIDATE =
  "Windows: shell is cmd.exe — PowerShell cmdlets (Write-Host, Get-Content) and bash heredocs do NOT work; use read_file/write_file. Prefer one plain command per tool call. When the shell security policy is on, operators (| > >> ; &&) are blocked — split the command, pass workdir=, or use write_file.";

const BASH_CANDIDATE_WIN = `${BASH_BASE_CANDIDATE}\n\n${BASH_WINDOWS_CANDIDATE}`;

const QUESTION_ANCHORS = [
  "interactive buttons",
  "plain-text",
  "Omit `options`",
  "multiple: true",
  "custom",
  "Type your own answer",
  "(Recommended)",
  "Max 3",
  "memory already answers",
  "this session",
];

const BASH_ANCHORS = [
  "Execute a shell command",
  "auto-background with a pid",
  "process tools",
  "enable_tools shell",
  "blocking wait",
  "ping/timeout/sleep",
  "background=true",
  "shell is cmd.exe",
  "PowerShell cmdlets",
  "heredocs",
  "read_file/write_file",
  "security policy is on",
  "one plain command",
];

describe("prompt A/B — compact tool descriptions", () => {
  it("question candidate preserves behavior anchors and is cheaper", () => {
    for (const anchor of QUESTION_ANCHORS) {
      expect(QUESTION_CANDIDATE, `missing anchor: ${anchor}`).toContain(anchor);
    }
    const before = estimateTokens(QUESTION_BASELINE);
    const after = estimateTokens(QUESTION_CANDIDATE);
    expect(after).toBeLessThan(before - 100);
  });

  it("bash candidate preserves Windows facts and background semantics", () => {
    for (const anchor of BASH_ANCHORS) {
      expect(BASH_CANDIDATE_WIN, `missing anchor: ${anchor}`).toContain(anchor);
    }
    const before = estimateTokens(BASH_BASELINE_WIN);
    const after = estimateTokens(BASH_CANDIDATE_WIN);
    expect(after).toBeLessThan(before - 100);
  });

  it("production descriptions match the winning variant", () => {
    expect(questionTool.description).toBe(QUESTION_CANDIDATE);
    expect(buildBashDescription("win32")).toBe(BASH_CANDIDATE_WIN);
    expect(buildBashDescription("linux")).toBe(BASH_BASE_CANDIDATE);
  });
});
