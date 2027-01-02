# Tools & UI Components

## Question Tool

> **Status: ENABLED (core set)** — `question` is registered in `registerAllTools()` and visible to the model in REPL and web UI. It is memory-aware: a pre-check skips questions memory already answers (reported, not asked), answers are session-only (persist via `remember` only when asked to), at most 3 unknown questions are asked per call. `approve` is registered alongside it for explicit Yes/No confirmation (reject returns `success:false`, so the loop treats it as a failure signal rather than answer text).

Interactive Q&A for clarifying ambiguous tasks, gathering preferences, and offering choices to the user.

### API

The model sends a `question` tool call with one or more questions:

```json
{
  "questions": [
    {
      "question": "Which framework do you prefer?",
      "header": "Framework choice",
      "options": [
        { "label": "React", "description": "Library from Meta" },
        { "label": "Vue", "description": "Progressive framework" },
        { "label": "Svelte", "description": "Compile-time framework" }
      ],
      "multiple": false,
      "custom": true
    }
  ]
}
```

**Parameters:**

| Field      | Required | Description                                                       |
| ---------- | -------- | ----------------------------------------------------------------- |
| `question` | yes      | Complete question text                                            |
| `header`   | no       | Short label (max 30 chars) shown above the question               |
| `options`  | no       | Array of `{label, description}` choices; omit for free-text       |
| `multiple` | no       | Allow selecting more than one option                              |
| `custom`   | no       | Allow typing a custom answer (default: true when options present) |

### UX

- **No options:** free-text input, returns the text.
- **Single selection:** numbered menu `[1] React — ...`, user enters a number.
- **Multiple selection:** comma-separated numbers `1,3`.
- **Custom entry:** automatically appended as the last option when `custom: true`.
- **Sequential questions:** shown as `Question 1/3` in the header.

### Implementation

- `src/tools/user-input.ts` — shared interactive primitive (`parseSelection`, `formatMenu`, `askChoice`, `askText`, `askUser`).
- `src/tools/question.ts` — tool definition, normalizes legacy `{question: string}` format, runs the memory pre-check (`splitByMemory`, max 3 unknown questions per call via `MAX_QUESTIONS_PER_CALL`), calls `askUser()` sequentially per question.
- `src/tools/approve.ts` — thin wrapper: two options (Yes/No), `success:false` on reject.

### Timeout Bypass

`question` and `approve` are marked `interactive: true` in `ToolDefinition`. The executor (`executor.ts`) skips the 60-second timeout for interactive tools — they block until the user answers.

### Known Limitations

- Multiple subagents in MoE parallel waves asking questions on the same stdin would conflict. Not supported.
- Headless/one-shot runs (`exitOnComplete`) fail fast instead of prompting; web UI works over SSE + `/api/answer`.
- Memory pre-check is keyword overlap (a memory line must share ≥2 significant words with question+options), not semantic: paraphrase or cross-language misses fail open (the user is asked normally).

### Frontend Input Ownership (`CommandInput.withInput`)

> **Status:** refactored (TUI-readiness). Slash commands no longer touch the terminal directly; they call `ctx.input.withInput(fn)`, and the frontend decides how to hand over input.

When a slash command needs to own input for a multi-step interactive flow (the setup wizard), it asks the frontend rather than reaching for `repl.rl`:

```typescript
// In any slash command action:
action: async () => {
  const answers = await ctx.input.withInput((prompt) => runSetup(prompt));
};
```

**How it works:**

- The terminal adapter (`createCommandInput`, `src/cli/command-context.ts`) implements `withInput` as `Repl.withExclusiveInput`, which sets `inputLocked = true` so the live prompt frame stops accepting input and channel output writes **directly** instead of via `printAbove`. Without this, the wizard's menus print over the live input line and the user sees bare `: ` prompts.
- `finally` guarantees `inputLocked` is cleared, including on errors.
- A TUI implements the same three methods with its own overlay/focus model — the command does not change.

`ctx.input.question(prompt)` (single question, e.g. `confirm`) is a separate method: it uses `Repl.askViaEditor`, which suspends and resumes the frame around one question rather than locking the whole flow.

### REPL Command Architecture

> **Status:** refactored into two layers (TUI-readiness). Commands used to receive one `ReplContext` with 20 members mixing services (frontend-agnostic) with terminal IO (`rl: LineInput`, `output: OutputChannel`). It is now split.

Commands are defined in `src/cli/repl-commands.ts` (separate from the REPL loop in `repl.ts`). They receive `ReplContext` = `CommandServices` + `CommandIO` (`src/cli/command-context.ts`):

```typescript
// src/cli/command-context.ts
export interface CommandServices {
  // Frontend-agnostic: identical for REPL, TUI, web, serve
  readonly config: AppConfig;
  readonly agent: Agent;
  readonly toolCtx: ToolContext;
  readonly sessionManager?: SessionManager;
  readonly skillsModule?: SkillsModule;
  readonly pluginManager?: PluginManager;
  readonly configDir: string;
  readonly baseDir: string;
  runAgent(input: string): Promise<void>;
  showHelp(command?: string): void;
  // …config snapshot, known models, reload, stop
}

export interface CommandOutput {
  // Required — the whole frontend surface for printing
  writeLine(text: string, stream?: "stdout" | "stderr"): void;
  clearScreen(): void;
  // Optional — a frontend that shows no info logs just ignores these
  writeOverlay?(text: string): void;
  setSuppressInfoLogs?(suppress: boolean): void;
  setShowDiagnostics?(show: boolean): void;
}

export interface CommandInput {
  withInput<T>(fn: (prompt: PromptInput) => Promise<T>): Promise<T>;
  question(prompt: string): Promise<string>;
  confirm(prompt: string): Promise<boolean>;
}

export type ReplContext = CommandServices & CommandIO & { registerCommand(...): void };
```

`OutputChannel` satisfies `CommandOutput` structurally — the terminal passes it through untouched. `Spinner` takes only `SpinnerSink` (`writeOverlay`) rather than the whole channel.

**To add a new slash command:** declare it in the catalog (`src/core/commands/spec.ts`) and define its action in `repl-commands.ts` — no changes to `repl.ts` needed. See below for why both.

### Command Catalog (declarative)

> **Status:** introduced for TUI-readiness. Slash commands had three descriptions that drifted silently: the `COMMAND_GROUPS` table (29 lines, hand-synced), the REPL registrations, and the web `HELP` list.

`src/core/commands/` holds the declarative half of the command registry — *what exists*, not *how it runs*:

- **`catalog.ts`** — `CommandSpec`, `CommandRegistry` (catalog + per-frontend actions via `bind()`), `parseCommandLine` (shared input parsing), `groupCommands`, `isAvailable`.
- **`spec.ts`** — all 29 commands as data: name, description, aliases, usage, examples, group, and per-surface availability.

**Actions are deliberately not unified.** The terminal prints ANSI through `OutputChannel`; the browser emits plain SSE lines. That difference belongs to the `CommandOutput` adapter, so each frontend keeps its own handlers and binds them to the shared catalog. A new frontend declares *which* commands it can execute; it does not reimplement the catalog.

Surfaces: `"terminal" | "tui" | "web"`. **Omitting `surfaces` means terminal + TUI** — a future TUI then gets the whole registry, while `["terminal", "tui", "web"]` additionally adds the browser and `["web"]` marks a browser-only command. Enumerating `"tui"` 29 times would guarantee a TUI's command set silently omits something.

`webName` records the one real name divergence: `/sessions` in the terminal is `/session` in the browser.

Guarded by `tests/core/command-catalog.test.ts`: the catalog covers exactly the commands the REPL registers (both directions), web-marked commands match the real web dispatcher, and aliases collide with nothing. `tests/cli/repl-help.test.ts` pins the user-visible `/help` output.

### REPL Line Editor

> **Status:** custom `LineEditor` restored (v0.33.0). Node's `readline` hangs under Bun on EOF and provides no wrapping/navigation, so the REPL uses a hand-rolled editor on TTY.

- `src/ui/line-editor.ts` — `LineEditor` implements `LineInput` (setPrompt/prompt/write/question/close/on) + `onKeyInput` host hook. TTY: raw mode + `emitKeypressEvents`; non-TTY: `data`-based line reading.
- `src/ui/line-math.ts` — pure layout math (wrap-by-width, `\n` hard breaks, CJK double-width, visual col↔char mapping), unit-tested separately from the editor.
- **Keys:** Enter/CR = submit; bare LF (`enter`) = insert `\n` (this is Ctrl+J); kitty `Shift+Enter` (`\x1b[13;2u`) and `Esc+Enter` also insert newline; bracketed paste (`\x1b[200~/201~`) inserts multi-line text; `Esc Esc` interrupt; up/down history; left/right/Home/End visual navigation over wrapped lines; Tab completion.
- **Rule:** after a CR submit the following LF (`enter`) from CRLF is swallowed — no double submit.
- **Why:** popular harnesses (opencode → OpenTUI + kitty keyboard protocol; Gemini CLI → ink; Claude Code/Codex/aider → custom keypress editors) never use `readline` for interactive input; full-screen TUIs stay out per rule #9.
- **Exit flow:** `Repl(…, exitOnClose: true)` (from `main.ts`) makes the close handler / stdin `end` exit the process so piped `echo "exit" | mma` terminates; tests construct `Repl` without it so `stop()` doesn't kill the runner.

## Browser Tool

Playwright-based headless browser for web navigation, form filling, and page interaction.

### Actions

| Action       | Parameters                       | Description                                  |
| ------------ | -------------------------------- | -------------------------------------------- |
| `open`       | `url`                            | Navigate to URL, returns element snapshot    |
| `click`      | `target` (number)                | Click element by snapshot index              |
| `type`       | `target`, `text`                 | Type text into element                       |
| `scroll`     | `direction` (up/down/top/bottom) | Scroll page                                  |
| `back`       | —                                | Go back in history                           |
| `forward`    | —                                | Go forward in history                        |
| `screenshot` | —                                | Capture page screenshot (delivered by capability) |
| `snapshot`   | —                                | Re-read current page elements                |
| `wait`       | `ms`                             | Wait for page changes                        |
| `close`      | —                                | Close browser session                        |

### Accessibility Tree Snapshot

Instead of raw HTML, returns compact numbered element list:

```
Page: "Example Domain"
URL: https://example.com

[1] link "More information..." → http://www.iana.org/domains/example
[2] textbox "Search"
[3] button "Submit"
```

Model interacts using element numbers (e.g., `click(target: 1)`).

### Vision Delivery (capability-based)

Whether a screenshot reaches the model is decided by **resolved model capabilities**, not by the model name:

- `resolveModelCapabilities` (`src/modules/providers/capabilities.ts`) merges, highest wins: user override (`config.modelCapabilities[model]`) → live native probe (`capabilities.vision` from LM Studio `/api/v1/models`, via `probeModel`) → provider preset.
- **Vision model**: the tool returns the screenshot as a real `image_url` content part (`ToolResult.images`). Fanned out by `queueToolImages` (`src/core/agent/tool-images.ts`) onto the next user message — the base64 never enters a `role:"tool"` string (not portable, and budget-truncated).
- **Text-only / unknown**: the tool returns the text snapshot plus a "screenshot unavailable" note. No base64 in context.

Screenshot buffers are resized by `bufferToDataUrl` (≤800px, JPEG) before encoding.

### Stuck Detection

Tracks repeated actions (same action + same URL × 3). Warns model to try different approach.

### Cookie Persistence

Cookies saved to `.mma/browser/cookies.json` between sessions. Enables staying logged in across agent runs.

### Config

```json
{
  "browser": {
    "enabled": true,
    "headless": true,
    "maxElements": 30,
    "maxContentChars": 2500,
    "maxConsoleEntries": 40,
    "maxConsoleLineChars": 400,
    "viewportWidth": 1280,
    "viewportHeight": 720,
    "navigationTimeout": 15000
  }
}
```

### Browser Driver + Node Bridge

> **Status:** implemented (v0.32.0). `BrowserSession` talks to a `BrowserDriver` (`src/modules/browser/driver.ts`) instead of Playwright directly. There are two drivers:

- **`PlaywrightDriver`** — direct in-process Playwright (`chromium.launch()`). Used under Node.
- **`BridgeDriver`** (`bridge-client.ts` + `bridge-server.mjs`) — Playwright runs in a child `node` process; RPC is JSON-lines over stdio (`spawn('node', [bridge-server.mjs])`).

`createBrowserDriver()` picks the driver at runtime:

- **Under Bun → BridgeDriver always.** Playwright's pipe/websocket transport hangs under Bun on some platforms (launch never returns). The bridge runs under Node, where Playwright works reliably (~85ms launch).
- **Under Node → try `PlaywrightDriver` (8s direct-launch timeout), on failure dispose and fall back to `BridgeDriver`.**

**Browser binary resolution (offline / locked-down machines).** Playwright pins an exact Chromium revision; if it was never downloaded (blocked CDN, no network) `chromium.launch()` fails with `Executable doesn't exist at …`. Both transports then fall back to an installed system browser:

- **Env overrides** (`resolveBrowserLaunchOverrides`, `driver.ts`): `MMA_BROWSER_EXECUTABLE=<abs path>` (e.g. `C:\Program Files\Google\Chrome\Application\chrome.exe`) or `MMA_BROWSER_CHANNEL=chrome|msedge|chromium`. An explicit override is honored as-is and suppresses the automatic fallback.
- **Automatic fallback** (`launchChromiumWithFallback`, mirrored in `bridge-server.mjs`): only when the bundled revision is missing, retry with `channel: "chrome"`, then `channel: "msedge"`. Unrelated launch errors are rethrown without fallback.

Bridge protocol: commands `ping | launch | goto | evaluate | content | title | url | waitLoad | screenshot | cookies | setCookies | back | forward | close`. Responses are `{id, ok, data|error, console, network}` — each reply carries any console/network events drained since the previous command (`goto` clears the buffers before navigating). The bridge caps console at 500 entries and network at 100; long console lines are truncated to `maxConsoleLineChars` (default 400) with `…`. Event capture is identical to the direct driver: `page.on('console')`, `page.on('pageerror')` → `ConsoleEntry`, `page.on('requestfailed')` → `NetworkErrorEntry`.

**Build/deploy note:** `bridge-server.mjs` is plain JS and must be shipped next to the bundled `dist/` — `scripts/copy-assets.ts` copies `src/modules/browser/bridge-server.mjs` → `dist/modules/browser/`. `bridge-client.ts` resolves its path via `import.meta.url`, so it works in both `src/` and `dist/` layouts. The CLI bundle keeps its dependencies external (`bun build --packages external`), so `playwright` is loaded from `node_modules` via `createRequire` inside the bridge.

- The snapshot includes a **Network errors** section (last 15 failed requests: `METHOD url → errorText`) and the console buffer (capped at `maxConsoleEntries`, default 40).

## Image Handling

MMA supports attaching images to the conversation via file path, URL, or clipboard.

### Image Processing Pipeline

Uses **Bun.Image** (built-in, zero dependencies) for image processing:

1. **Clipboard paste** (`Ctrl+V` or `/image clipboard`):
   - `Bun.Image.fromClipboard()` reads PNG/JPEG/WebP/GIF/BMP from system clipboard
   - Auto-resizes to 800px max width (preserving aspect ratio)
   - Converts to JPEG quality 60 (~5-15KB, ~2-4K tokens)
   - Falls back to platform-specific commands on Linux (xclip/wl-paste)

2. **File path** (`/image ./photo.png`):
   - Reads file, resizes via Bun.Image, converts to JPEG
   - Default: 800px max width, JPEG quality 60

3. **URL** (`/image https://example.com/img.png`):
   - Fetches image, resizes, converts to JPEG

### Token Budget

- **Before**: 200KB PNG → 260KB base64 → ~65K tokens (fills 32K context instantly)
- **After**: 200KB PNG → ~10KB JPEG → ~2.5K tokens (fits comfortably)

### Sources

- `src/llm/image-utils.ts` — `readClipboardImage()`, `loadFileAsDataUrl()`, `bufferToDataUrl()`
- `src/tools/attach-image.ts` — `attach_image` tool
- `src/cli/repl.ts` — `/image` command + `Ctrl+V` handler

### Config

No configuration needed — Bun.Image is built into Bun 1.3.14+.

## Tool Set Narrowing (on-demand enable)

> **Status:** implemented (v0.40.0). The main agent loop exposes only a small default tool set instead of all ~28 — fewer schema tokens in every LLM call (~2100 vs ~3500).

- **Config `tools`** (`src/config/types.ts` `ToolsConfig`): `defaultTags` (default `["file","code"]`) + `enableOnDemand` (default `true`).
- **`alwaysOn` flag** on `ToolDefinition` (`src/tools/types.ts`) — tools that survive any tag filter; `getAllForLLM()`/`getByTags()`/`filterToolsByTags()` all keep them. Structural tools `plan`/`todo`/`verify`/`project_map`/`lsp_check`/`session_info` are `alwaysOn`, so plan enforcement, LSP checks and session self-inspection survive narrowing. Interactive `question`/`approve` and skill routing `load_skill` are also `alwaysOn` (P5) — the model must always be able to ask and load skills, whatever the task type.
- **P5 auto-narrowing** (`src/tools/auto-tags.ts`, wired in `Agent.run`): before the first LLM call the raw user message is classified deterministically (en+ru keyword heuristics, no LLM cost) and the implied tags are pre-seeded into the shared `activeToolTags` — additively, so mid-session `enable_tools` grants are never removed. A trivial chat stays on `file`/`code` + alwaysOn (~all schemas saved); a web task arrives with `research` already visible, no `enable_tools` round-trip. Recall-biased for `research`, precision-biased for `browser`/`shell`/`memory`/`vision`.
- **`enable_tools` tool** (`src/tools/enable-tools.ts`, `alwaysOn`) — the model pushes tags (e.g. `["research"]`) into the shared mutable `activeToolTags` array; the agent loop recomputes the LLM tool set **every iteration** (`agent.ts`), so enabled tools appear next turn.
- **Hidden-tools prompt block** (`src/tools/hidden-tools-block.ts`, wired via `getDynamicPromptBlocks` in `bootstrap.ts`) — lists tag-grouped hidden tools so the model knows they exist and can call `enable_tools` or route via `subagent tool_tags`.
- **Default set (18):** file tools, bash (code), subagent, chunk_query, download_file, mcp_call, pipeline_run + alwaysOn (plan/todo/verify/project_map/lsp_check/session_info/enable_tools). **Hidden (11):** web_search/web_fetch/web_browse (research), browser, attach_image, process_list/process_log/process_kill/process_wait, remember/recall, search_history.

## Session Self-Inspection

The model can answer questions about the session it is running in without shelling out:

- **`session_info` tool** (`src/tools/session-info.ts`, `alwaysOn`) — returns id, name, model, provider, context window, message count, created/updated timestamps, plus **live context usage** (`tokens / history budget (percent)`) from `ContextManager.getSnapshot()`. Reads live metadata through a `sessionManager` getter on `ToolContext` (wired in `bootstrap.ts`, like `sessionId`/`sessionContext`), so a REPL `/new` or `/resume` is reflected immediately. Added because the model otherwise reported having "no access to session metadata".
- **System-prompt block** (`SessionModule.getSystemPromptBlock`, collected via `getDynamicPromptBlocks` in `bootstrap.ts`) — a compact `[Session: "name" (id) | model: … | context: … tokens]` line. Deliberately carries **stable per-session fields only** (no message count) so the system prompt does not mutate every turn and the prefix KV-cache survives (rule #10). Live values are served by the `session_info` tool. It is collected dynamically, not at bootstrap: the session is created during bootstrap with `messageCount === 0`, so a static collect always yielded `null` (the previous silent bug).
- `enableOnDemand: false` restores legacy all-tools behavior (no `enable_tools` registered, empty tags → `getAllForLLM` returns everything).
- Subagent guard (`src/tools/subagent.ts`) uses `getByTags` for unknown-tag detection (alwaysOn tools otherwise masked it).
- **`subagent` `expert_tag`** (2.20.0): resolved to the configured expert's `tool_tags` (via `getExpertConfig`) when no explicit `tool_tags` are given; an unknown tag fails fast with the list of configured experts. Previously the parameter was silently ignored. `subagent.timeoutMs` (default 180000) is now an idle timeout (no events), `subagent.maxDurationMs` (default 1800000) is the hard cap; both cancel the child agent. `ToolDefinition.timeoutMs` may be a function of the tool context.

## Web Fetch / Search (2.20.0)

- **Content extraction** (`src/tools/html-content.ts`): `web_fetch` extracts the densest `<main>`/`<article>` instead of dumping every tag, and flags JS shells (lots of markup, almost no text) as `tool.web_fetch_no_content` ("use the browser tool") rather than returning navigation as a success.
- **Direct URLs** (`src/tools/web-search.ts`): DuckDuckGo redirect links (`//duckduckgo.com/l/?uddg=…`) are unwrapped to direct URLs (`unwrapDdgUrl`) so the model can actually fetch them.

## Log Redaction (2.20.0)

- `sanitizeLogMessageTargeted` (`src/modules/security/data-sanitizer.ts`) — targeted secret patterns only (no generic 30+ char rule) — is used for tool args/results and user messages, so long URLs/slugs/hashes survive in `session.jsonl`/`history.jsonl` (resume fidelity) while real secrets stay masked. `sanitizeLogMessage` (strict, includes the generic rule) remains for command sanitization.

## LSP Diagnostics

Language Server Protocol over stdio (`src/modules/lsp/`). One client for all
languages; a fresh server is spawned per check (`spawn → initialize → didOpen →
publishDiagnostics → shutdown`). Diagnostics reach the model three ways:
`onAfterTool` after `write_file`/`edit_file` (appends `[LSP errors]`/`[LSP
warnings]`), the on-demand `lsp_check` tool, and the session-start baseline
(`startup-check.ts`). The REPL banner probes applicable servers (`probe.ts`) and
`/lsp doctor` diagnoses them on demand.

### Download & launch

- **npx servers** (typescript/javascript, python `pyright`, json/html/css,
  angular) auto-download from the npm registry on first use; timeouts are
  30–60s to cover a cold cache, and `initialize` retries once.
- **Native servers** (`rust-analyzer`, `gopls`) are `autoInstall: false` — not
  downloaded; missing → `binary-missing`.
- **A globally installed binary wins over npx.** `resolveNpxLaunch`
  (`resolve.ts`) recognizes the strict `[--yes] [--package X]… <binary> --stdio`
  layout and, if `<binary>` is on PATH (`findOnPath`), runs it directly and
  strips the npx wrapper. This is the supported path for locked-down machines.
- Workspace root comes from the edited file's project markers
  (`project-root.ts`), not from the agent's baseDir.

### Locked-down networks (`/lsp doctor`, `MMA_LSP_OFFLINE`)

When there is no internet / no registry access, `/lsp doctor` prints per-server
applicability, whether the binary is on PATH, whether npx would be used, and a
classified reason + hint:

| Class | Meaning | Fix |
| --- | --- | --- |
| `binary-missing` | native server not on PATH | install it / set `command` |
| `offline` | npx needed but `MMA_LSP_OFFLINE` is set | install binary / unset flag |
| `network` | npx download/initialize failed (registry?) | PATH, registry mirror, offline |
| `timeout` | initialize too slow, binary present | raise `lsp.servers.<lang>.timeout` |
| `spawn-failed` | command failed to spawn | check command and PATH |
| `server-error` | other protocol/server error | check server logs |

Options for a closed network (in `~/.mma/config.json` or `<project>/.mma/config.json`):

1. **Install the language server once** (internal mirror) and put it on PATH —
   MMA then skips npx automatically.
2. **Point at an absolute binary**:
   ```json
   { "lsp": { "servers": { "python": {
     "command": "C:/tools/pyright-langserver.cmd",
     "args": ["--stdio"], "autoInstall": false } } } }
   ```
3. **Point npx at an internal registry** (npx honours the env it is spawned
   with; server `env` is merged over `process.env`):
   ```json
   { "lsp": { "servers": { "typescript": {
     "env": { "npm_config_registry": "https://npm.internal.example/" } } } } }
   ```
4. **`MMA_LSP_OFFLINE=1`** — no npx at all: only PATH binaries are used; a server
   that would need npx reports `offline` instead of silently hanging.
5. **Disable** — `lsp.enabled: false` globally or `enabled: false` per server.

Since `LspModule` copies `config.lsp` at bootstrap, these settings apply on the
next start (there is no `/config lsp.*` surface yet). A failed check appends a
`hint:` line under `[LSP check failed]`; after 3 consecutive failures the server
is disabled for the session with `[LSP disabled]`.

## Process Management

Long-running commands (dev servers, watchers) no longer block the agent.

### Bash behavior

- The `bash` tool uses **async spawn** (non-blocking event loop); the old `execSync` blocking behavior is gone.
- Any command still running after the grace window (15s, `BASH_GRACE_MS` in `src/config/timeouts.ts`) is **auto-promoted to the background** — it returns a process id and partial output instead of hanging. Explicit `background:true` processes are marked `origin:"explicit"` and survive the turn boundary; auto-promoted ones are stopped at turn end. Detection is behavioral (process still alive), never text matching, so a command mentioning "vite"/"dev" runs normally while a genuinely long-running command is always caught.
- Force background immediately with `background: true` (short settle window to surface spawn failures), force foreground with `background: false`.
- A command that fails to spawn (bad `workdir`, missing shell) returns `[process error] ...` with `success: false` instead of a fake "Started" line.
- Foreground commands are killed on the executor timeout (60s) via kill-by-call-id (`registerKillable` in `src/modules/processes/runner.ts`).

### Management tools

| Tool           | Purpose                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `process_list` | List background processes: id, PID, command, status, last output line                                               |
| `process_log`  | Show buffered output of a background process (`id`, optional `tail`)                                                |
| `process_kill` | Kill a background process tree (`id`) — works even though `kill`/`pkill` are blocked by the bash security blacklist |
| `process_wait` | Block until a background process finishes (`id`, `timeoutMs` default 30s/max 110s, short `tail`) — one call instead of polling `process_log` or sleeping via ping |

- PIDs are tracked in `src/modules/processes/registry.ts` (per-session, capped at 20 entries, 2000 log lines each). Windows output is decoded from the OEM code page (CP866) so Cyrillic is not garbled. Output buffers are capped.
- Windows: processes are killed with `taskkill /pid <pid> /T /F`; POSIX: process-group kill (`detached` spawn).
- `Agent.shutdown()` kills all remaining background processes (no orphans).

### Result Memoization

Repeated deterministic reads do not re-run (each repeat used to cost a full LLM iteration plus chat lines):

- **`cacheable` flag** on `ToolDefinition` (`src/tools/types.ts`) — the executor (`src/tools/executor.ts`) memoizes successful results keyed by session + tool + arguments (120s TTL, 100 entries). Marked: `read_file`, `list_dir`, `glob`, `grep`, `file_info`. Any non-cacheable execution wipes the memo (even a failed command can half-apply).
- **`manualMemo` + `isMemoizableCommand`** (`src/tools/bash.ts`) — bash manages its own entries because cacheability is per-command: single read-only invocations (`npm view`, `git status/log/diff`, `dir`/`ls`, `echo`, `--version` queries; never compound `&||<>;` commands, never `background:true`) are served from the memo; anything else invalidates it. Only successes are stored (failures may be transient).
- The repetitive-call warning (`StuckDetector`) points `process_log` poll loops at `process_wait` (`exec.repetitive_process_log_hint`).


## Плагины и DLP (`file-content`)

Инструмент плагина участвует в защите содержимого только если объявляет пути:

```ts
security: { caps: ["filesystem.read"], pathArgs: ["path"] }
```

С `pathArgs` executor тегирует вывод как `file-content`, если путь попадает под
`providerBlockGlobs`: внешний провайдер увидит `[FILE]`, локальный — оригинал.
Без объявления вывод плагина считается обычным текстом (остаётся только
regex-редакция секретов). Угадывать пути за плагин нельзя — это привело бы к
ложным тегам и овер-маскированию.
