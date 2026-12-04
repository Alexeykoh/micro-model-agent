---
name: MMA Development
description: Playbook for developing the MMA (micro-models-agent) repo тАФ branches, gates, definitions of done, recipes, traps, live web UI verification with browser tools (selectors, sessions, SSE). Use for any code, test or docs change in this repository, including browser checks of mma web.
---

# MMA тАФ development playbook

`AGENTS.md` is the normative rulebook (always loaded); this skill is the **practical
playbook** тАФ the order of operations and copy-paste recipes. When they conflict,
AGENTS.md wins; report the conflict.

**Version baseline: 0.26.3.** Release inventory (what shipped in 0.26.2/0.26.3,
which tests guard it and what was checked live) lives in
`docs/agents/release-features-0.26.3.md`; `CHANGELOG.md` keeps the full history.
Read the inventory before changing a subsystem you have not touched since 0.26.1.

## Start a task

1. Default branch point is `dev`; name the branch `<type>/<short-name>`
   (`feat/|fix/|docs/|refactor/|chore/`). Never work in `dev` directly; never
   commit to `master` (release branch). Exception: when the user explicitly asks
   for a branch from the current line (e.g. live work on `integration/vX.Y.Z-*`),
   follow that instruction тАФ the user's branch point wins over the default.
2. If the change touches a **contract** (data path, module boundary, enforcement
   point, event format, config schema) тАФ write the spec first in
   `docs/specs/<YYYY-MM-DD>-<topic>-design.md`, commit it in the same branch and
   list it in `docs/specs/README.md` (the normative index of live specs). When a
   contract is replaced or a feature ships, the spec/plan is **deleted**, not
   archived тАФ history stays in git (rules in `docs/README.md`). Docs gates:
   `tests/docs-link-check.test.ts`, `tests/docs-consistency.test.ts`.
3. If it touches `src/core/`, `src/tools/executor.ts`, `src/modules/security/`,
   `src/config/` тАФ read ┬з1 of `docs/specs/2026-10-12-architecture-v2-design.md` first.
4. Split: a task that edits core + module + web + config is **four waves**, each with
   its own verifiable result.

## Definition of done (all of it)

```bash
bun test                                    # full suite, must be green
bun test tests/core/agent.test.ts           # one file
bun test tests/core/agent.test.ts -t "name" # one test
bun run quality                             # typecheck + frontend + check:arch + lint + fallow + harness gate
```

- Behavior change тЖТ a test that **would fail** without your change.
- UI/CLI change тЖТ a live run (`bun run mma "<prompt>"`), evidence in `session.jsonl`/log.
- Text visible to the model/user тЖТ evidence in `session.jsonl` or a log entry.
- Docs-only тЖТ `bun test tests/docs-link-check.test.ts tests/docs-consistency.test.ts`
  (links resolve; single-source descriptions don't drift).
- Check all three dimensions: user UX ┬╖ model ergonomics ┬╖ adjacent modules.
- CI is stricter: coverage 87% funcs / 90% lines, `bun run evals:check`,
  `bun test tests/replay`, POSIX `bun run quality:posix`, `bun audit` and a
  lockfile pre-commit guard. Local green тЙа CI green.
- Integration: merge to `dev` only when both commands are green.

## Recipes

**New tool** тАФ `src/tools/<name>.ts`, add to `registerAllTools` array in
`src/tools/index.ts`. `ToolDefinition` must declare
`security: { caps, pathArgs?, urlArgs?, manual? }` (compile error without it);
enforcement happens in `ToolExecutor.execute()`, **never** in the handler. Set
`tags`, `alwaysOn`, `timeoutMs`, `boundedOutput` deliberately. A file-writing tool
with `pathArgs` must be in `OP_BY_TOOL` (or `EXCLUDED_TOOLS` with a reason) in
`src/modules/changes/capture.ts` тАФ `tests/arch/changes-coverage.test.ts` guards it,
and `/undo` rollback depends on the snapshot.

**New config key** тАФ declare the key in a `src/config/registry-extra-*.ts` group
(aggregated by `registry-extra.ts`; `registry.ts` is grandfathered) but put the
**value in `DEFAULTS`** in `src/config/defaults.ts` тАФ bootstrap/agent must not
fabricate config sections from literals (`tests/arch/default-single-source.test.ts`).
Types: string/int/share/bool/enum/json/list. `set` returns effects
(`context.resize`, `provider.rebuild`тАж), not booleans. A user-facing key also needs
a `PANEL_SECTIONS` entry in `src/modules/webui/assets/js/settings/controls.ts` and
i18n keys in both dictionaries; a new domain goes in `src/config/domains.ts`.

**New slash command** тАФ add a `SPEC_DEFS` entry in `src/core/commands/spec.ts`
(types and registry live in `catalog.ts`), bind the handler in
`src/cli/repl-commands*.ts` via the handler map. Never a chain of `if`. Set
`surfaces` only where a real handler exists (`web` requires a web or client-side
handler) тАФ `tests/core/command-catalog.test.ts`. Add i18n keys to **both**
`en.json` and `ru.json` (`tests/i18n.test.ts` enforces parity).

**New built-in skill** тАФ `src/modules/skills/builtin/<file>.md`, frontmatter
`name` (required), `description`, `keywords`, `mma_version: 2`. Copied to
`dist/skills/builtin/` by `scripts/copy-assets.ts` at build тАФ it only loads from the
bundled `dist/main.js`; while developing, test via `.mma/skills/` (gitignored, scanned
per run).

**New module** тАФ `src/modules/<name>/`, wire in a bootstrap phase under
`src/core/bootstrap/`; decide `critical?`/`teardown?` (┬з3.3 of the v2 spec). Module
imports core only via `src/core/api/` тАФ `tests/arch/module-boundaries.test.ts`.

**╨Т╨╜╨╡╤И╨╜╨╕╨╣ ╨┐╨╗╨░╨│╨╕╨╜ (0.26.3)** тАФ ╤Д╨░╨╣╨╗ `.ts`/`.js` ╨╕╨╗╨╕ ╨┐╨░╨┐╨║╨░ ╤Б entry ╨┐╨╛ ╨┐╨╛╤А╤П╨┤╨║╤Г
`plugin.ts тЖТ plugin.js тЖТ index.ts тЖТ index.js` ╨▓ `~/.mma/plugins/` (global) ╨╕╨╗╨╕
`<project>/.mma/plugins/` (project); ╨▓╤Б╤В╤А╨╛╨╡╨╜╨╜╤Л╨╡ тАФ ╨▓ `src/modules/plugins/builtin/`.
╨Ь╨░╨╜╨╕╤Д╨╡╤Б╤В╨░ ╨╜╨╡╤В: ╨╝╨╡╤В╨░╨┤╨░╨╜╨╜╤Л╨╡ ╨╢╨╕╨▓╤Г╤В ╨▓ ╤Н╨║╤Б╨┐╨╛╤А╤В╨╡ `AgentPlugin` (`export default` ╨╕╨╗╨╕
`export const plugin`; ╨╖╨░╨│╤А╤Г╨╖╤З╨╕╨║ ╨▒╨╡╤А╤С╤В `mod.default || mod.plugin`). ╨Ш╨╝╤П тАФ
`^[a-z0-9][a-z0-9._-]{0,63}$`: ╤В╨╛╨╗╤М╨║╨╛ ╨╛╨╜╨╛ ╨╢╤С╤Б╤В╨║╨╛ ╨╛╨▒╤П╨╖╨░╤В╨╡╨╗╤М╨╜╨╛, ╨┐╨╗╨╛╤Е╨╕╨╡ `version`,
`author`, `description`, `homepage`, `permissions` ╨┤╨░╤О╤В warning, ╨╜╨╡ ╨╛╤В╨║╨░╨╖.
╨Ю╨┤╨╜╨╛╨╕╨╝╤С╨╜╨╜╤Л╨╡ ╨┤╨╡╨┤╤Г╨┐╨╗╨╕╤А╤Г╤О╤В╤Б╤П ╨┐╨╛ `version` (╤Б╤В╨░╤А╤И╨░╤П ╨┐╨╛╨▒╨╡╨╢╨┤╨░╨╡╤В); `minMmaVersion`
╨▓╤Л╤И╨╡ ╤В╨╡╨║╤Г╤Й╨╡╨╣ ╨▓╨╡╤А╤Б╨╕╨╕ MMA ╨┐╤А╨╛╨┐╤Г╤Б╨║╨░╨╡╤В╤Б╤П ╨╖╨░╨│╤А╤Г╨╖╤З╨╕╨║╨╛╨╝. ╨в╨╕╨┐╤Л ╨╕╨╝╨┐╨╛╤А╤В╨╕╤А╤Г╨╣ ╨╕╨╖ ╨║╨╛╤А╨╜╤П
╨┐╨░╨║╨╡╤В╨░ (`micro-models-agent`), ╨╜╨╡ ╨╕╨╖ `src/`: `AgentPlugin`, `ToolDefinition`,
`UiNode`, `WebUiBridge`, `WebActionRequest`, `PluginSettingDef`. ╨Э╨╛╤А╨╝╨░╤В╨╕╨▓╨╜╤Л╨╣
╨│╨╕╨┤ тАФ `docs/plugins.md`; `docs/agents/plugins.md` ╨╜╨╡ ╤Б╤Г╤Й╨╡╤Б╤В╨▓╤Г╨╡╤В.

- **╨в╤Г╨╗╤Л ╨┐╨╗╨░╨│╨╕╨╜╨░** тАФ `getToolDefinitions(): ToolDefinition[]`; ╨╕╨╝╤П ╨▓ ╤А╨╡╨╡╤Б╤В╤А╨╡
  `plugin__<name>__<tool>`, ╤В╨╡╨│ `plugin:<name>`, `alwaysOn` **╨┐╨╛ ╤Г╨╝╨╛╨╗╤З╨░╨╜╨╕╤О false**
  (`src/modules/plugins/tool-defs.ts`, `tests/plugin-tools.test.ts`) тАФ ╨╗╨╕╨▒╨╛
  `enable_tools plugin:<name>`, ╨╗╨╕╨▒╨╛ `alwaysOn: true` ╨▓ ╨╛╨┐╤А╨╡╨┤╨╡╨╗╨╡╨╜╨╕╨╕. ╨б╤В╤А╨╛╨║╨░
  `docs/plugins.md:389` ╨╕ ╨║╨╛╨╝╨╝╨╡╨╜╤В ╨▓ `src/modules/types.ts` ╨┐╤А╨╛ `true` ╤Г╤Б╤В╨░╤А╨╡╨╗╨╕.
  ╨Ю╨▒╤К╤П╨▓╨╗╤П╨╣ `security: { caps, pathArgs?, urlArgs?, manual? }`: ╤А╨╡╨│╨╕╤Б╤В╤А╨░╤Ж╨╕╤П ╨╡╨│╨╛
  ╨╜╨╡ ╨▓╨░╨╗╨╕╨┤╨╕╤А╤Г╨╡╤В, ╨╜╨╛ enforcement ╤З╨╕╤В╨░╨╡╤В ╨╕╨╝╨╡╨╜╨╜╨╛ ╨╡╨│╨╛; `boundedOutput: true`, ╨╡╤Б╨╗╨╕
  ╤Е╨╡╨╜╨┤╨╗╨╡╤А ╤Б╨░╨╝ ╤А╨╡╨╢╨╡╤В ╨▓╤Л╨▓╨╛╨┤; ╨▓╨╛╨╖╨▓╤А╨░╤Й╨░╨╣ ╨╝╨╛╨┤╨╡╨╗╨╡╤З╨╕╤В╨░╨╡╨╝╤Л╨╣ `{ output, success? }` тАФ
  UI-╨▒╨╗╨╛╨║╨╕ ╨▓ ╨║╨╛╨╜╤В╨╡╨║╤Б╤В ╨╝╨╛╨┤╨╡╨╗╨╕ ╨╜╨╡ ╨╕╨┤╤Г╤В. ╨Ь╤Г╤Б╨╛╤А ╨▓ ╨╛╨┐╤А╨╡╨┤╨╡╨╗╨╡╨╜╨╕╨╕ ╨╕╨╗╨╕ ╨║╨╛╨╗╨╗╨╕╨╖╨╕╤П ╨╕╨╝╨╡╨╜╨╕ =
  ╨┐╨╗╨░╨│╨╕╨╜ ╤В╨╡╤А╤П╨╡╤В **╨▓╤Б╨╡** ╤В╤Г╨╗╤Л, ╤Е╤Г╨║╨╕ ╨╛╤Б╤В╨░╤О╤В╤Б╤П ╨╢╨╕╨▓╤Л.
- **╨Э╨░╤Б╤В╤А╨╛╨╣╨║╨╕** тАФ `settingsSchema` (`string|number|boolean|enum|list|json`,
  `secret: true`; ╨║╨╗╤О╤З `^[A-Za-z][A-Za-z0-9_]{0,63}$`). ╨Ч╨╜╨░╤З╨╡╨╜╨╕╤П: ╨┐╨░╨┐╨║╨░-╨┐╨╗╨░╨│╨╕╨╜ тЖТ
  `<dir>/settings.json`, ╤Д╨░╨╣╨╗-╨┐╨╗╨░╨│╨╕╨╜ тЖТ `<name>.settings.json` ╤А╤П╨┤╨╛╨╝; ╨▓╤Б╤В╤А╨╛╨╡╨╜╨╜╤Л╨╡ тЖТ
  `<MMA_CONFIG_DIR>/plugin-settings/<name>.settings.json`. ╨Т ╤Е╤Г╨║╨░╤Е тАФ
  `ctx.settings.get(name)` (╨┤╨╡╤Д╨╛╨╗╤В╤Л + ╤Д╨░╨╣╨╗, ╨║╤Н╤И ╨┐╨╛ mtime, ╨║╨╛╨┐╨╕╤П ╨╜╨░ ╨▓╤Л╨╖╨╛╨▓), ╨▓ ╨▓╨╡╨▒╨╡ тАФ
  ╤И╨╡╤Б╤В╨╡╤А╤С╨╜╨║╨░ ╨▓ `Plugins ┬╖ MCP`. ╨б╨╡╨║╤А╨╡╤В ╨▓ GET ╨┐╤Г╤Б╤В╨╛╨╣, ╨┐╤Г╤Б╤В╨╛╨╣ PUT ╤Б╨╛╤Е╤А╨░╨╜╤П╨╡╤В ╨┐╤А╨╡╨╢╨╜╨╡╨╡.
  `permissions` тАФ ╨┤╨╡╨║╨╗╨░╤А╨░╤Ж╨╕╤П ╨┤╨╗╤П ╨┐╨╛╨║╨░╨╖╨░, ╨╜╨╡ sandbox; ╨╜╨╡╨╕╨╖╨▓╨╡╤Б╤В╨╜╤Л╨╡ ╨┐╤А╨░╨▓╨░ тАФ warning.
- **UI-╨▒╨╗╨╛╨║╨╕** тАФ `ctx.webUi` ╨┐╨╛╨┤╨╝╨╡╤И╨╕╨▓╨░╨╡╤В╤Б╤П ╤В╨╛╨╗╤М╨║╨╛ ╨┐╤А╨╕ ╨╝╨╛╤Б╤В╨╡ ╨▓╨╡╨▒╨░ ╨╕ ╤Б╨╡╤Б╤Б╨╕╨╕ ╨▓ ctx;
  ╤Б╨╜╨░╤З╨░╨╗╨░ `available()`. `emit(node, { sessionId?, anchor?: "feed" | {tool} })`
  ╨▓╨╛╨╖╨▓╤А╨░╤Й╨░╨╡╤В id, `update(id, node)` ╨╕ `remove(id)` ╤А╨░╨▒╨╛╤В╨░╤О╤В ╤В╨╛╨╗╤М╨║╨╛ ╤Б╨╛ ╤Б╨▓╨╛╨╕╨╝╨╕
  ╨▒╨╗╨╛╨║╨░╨╝╨╕. `UiNode` тАФ ╨╖╨░╨║╤А╤Л╤В╤Л╨╣ ╨╜╨░╨▒╨╛╤А `text/markdown/code/kv/list/table/callout/
  progress/cards/actions`; ╨╜╨╕╨║╨░╨║╨╕╤Е plugin HTML/JS/CSS ╨▓ `mma web`
  (`examples/plugins/web-ui` тАФ ╨╛╤В╨┤╨╡╨╗╤М╨╜╤Л╨╣ ╤Б╨╡╤А╨▓╨╡╤А, ╨╜╨╡ ╨╕╨╜╤К╨╡╨║╤Ж╨╕╤П). ╨Ш╨║╨╛╨╜╨║╨╕ ╨║╨░╤А╤В╨╛╤З╨╡╨║ тАФ
  ╨╖╨░╨║╤А╤Л╤В╤Л╨╣ ╨╜╨░╨▒╨╛╤А `sun`, `cloud-sun`, `cloud-rain`, `snowflake`, `wind`,
  `droplets`, `thermometer`; ╨╜╨╡╨╕╨╖╨▓╨╡╤Б╤В╨╜╨╛╨╡ ╨╕╨╝╤П ╤А╨╕╤Б╤Г╨╡╤В ╨┐╤Г╤Б╤В╨╛╨╣ SVG. ╨Ы╨╕╨╝╨╕╤В╤Л: 16 KiB
  ╨╜╨░ ╤Г╨╖╨╡╨╗, 200 ╤Г╨╖╨╗╨╛╨▓, 8 ╨║╨░╤А╤В╨╛╤З╨╡╨║, 5 ╨┤╨╡╨╣╤Б╤В╨▓╨╕╨╣, 200 ╨▒╨╗╨╛╨║╨╛╨▓ ╨╜╨░ ╤Б╨╡╤Б╤Б╨╕╤О. `actions`
  ╨▓╤Л╨╖╤Л╨▓╨░╤О╤В `onWebAction` ╤В╨╛╨╗╤М╨║╨╛ ╤Г ╨▓╨╗╨░╨┤╨╡╨╗╤М╤Ж╨░ ╨▒╨╗╨╛╨║╨░: 10 c, ╨╛╨┤╨╕╨╜ ╨▓ ╨┐╨╛╨╗╤С╤В╨╡ (`409`),
  ╤В╨░╨╣╨╝╨░╤Г╤В `504`. ╨С╨╗╨╛╨║╨╕ ╤Е╨╛╨┤╨░ ╨╛╤В╨║╨╗╨░╨┤╤Л╨▓╨░╤О╤В╤Б╤П ╨┤╨╛ `turn_end`; ╨┐╨╛╤Б╨╗╨╡ ╨╜╨╡╨│╨╛ ╨▓╨╕╨┤╨╡╨╜
  ╨┐╨╛╤Б╨╗╨╡╨┤╨╜╨╕╨╣ ╨┐╨╛ emit, ╨╛╤Б╤В╨░╨╗╤М╨╜╤Л╨╡ тАФ ╨╖╨░ `тЖ│ N ╨▒╨╗╨╛╨║╨╛╨▓ ┬╖ ╨┐╨╛╨║╨░╨╖╨░╤В╤М` ╨▓ `.ublock-rest`;
  `anchor` ╨┐╨╛╨╖╨╕╤Ж╨╕╤О ╨╜╨╡ ╨╖╨░╨┤╨░╤С╤В. ╨Я╤А╨╕╨╝╨╡╤А╤Л: `examples/plugins/weather-widget/`,
  `examples/plugins/web-ui-blocks/`.
- **╨Ц╨╕╨╖╨╜╨╡╨╜╨╜╤Л╨╣ ╤Ж╨╕╨║╨╗ / reload** тАФ `onUnload` ╨╛╨▒╤П╨╖╨░╨╜ ╨╖╨░╨║╤А╤Л╤В╤М ╤Б╨╡╤А╨▓╨╡╤А╤Л ╨╕ ╤В╨░╨╣╨╝╨╡╤А╤Л:
  `mma plugins reload` / `POST /api/reload/plugins` = unload тЖТ ╤Б╨▒╤А╨╛╤Б require-╨║╤Н╤И╨░
  тЖТ ╤З╤В╨╡╨╜╨╕╨╡; ╨┐╨╛╨┤ Node `.ts` ╨║╨╛╨┤ ╨╛╤Б╤В╨░╤С╤В╤Б╤П ╤Б╤В╨░╤А╤Л╨╝ (`staleTs` ╨▓ ╨╛╤В╤З╤С╤В╨╡), ╨╜╤Г╨╢╨╡╨╜
  ╤А╨╡╤Б╤В╨░╤А╤В. Disable тЙа sandbox: ╨╝╨╛╨┤╤Г╨╗╤М ╤Г╨╢╨╡ `require`-╨╜╤Г╤В. ╨Э╨╡ ╨╖╨░╨│╤А╤Г╨╖╨╕╨▓╤И╨╕╨╣╤Б╤П ╨┐╨╗╨░╨│╨╕╨╜
  ╨▓╨╕╨┤╨╡╨╜ ╤Б ╨┐╤А╨╕╤З╨╕╨╜╨╛╨╣ ╨▓ `mma plugins list` ╨╕ ╨▓╨║╨╗╨░╨┤╨║╨╡ Plugins.
- **Capability ╨░╨│╨╡╨╜╤В╨░** тАФ `define_capability` (╤В╨╡╨│ `meta`, ╤Б╨║╤А╤Л╤В) ╨┐╨╕╤И╨╡╤В ╤З╨╡╤А╨╜╨╛╨▓╨╕╨║
  ╨▓ `<project>/.mma/plugins/drafts/<name>.ts` ╨╕ ╨╕╨╜╨╡╤А╤В╨╡╨╜ ╨▒╨╡╨╖ ╨╝╨░╤А╨║╨╡╤А╨░
  `.mma/plugins/.drafts-approved`; ╤Б╨╛╨│╨╗╨░╤Б╨╕╨╡ ╨┐╤А╨╛╨╡╨║╤В╨╜╨╛╨╡, ╨┐╨╛╨║╨░╨╖╤Л╨▓╨░╨╡╤В╤Б╤П ╨┐╨╛╨╗╨╜╤Л╨╣ ╨║╨╛╨┤;
  `permissions` ╨╛╨▒╤П╨╖╨░╤В╨╡╨╗╤М╨╜╤Л, `eval` ╨╜╨╡ ╨╕╤Б╨┐╨╛╨╗╤М╨╖╤Г╨╡╤В╤Б╤П; ╨╗╨╕╨╝╨╕╤В `plugins.maxDrafts`
  (╨┐╨╛ ╤Г╨╝╨╛╨╗╤З╨░╨╜╨╕╤О 10, LRU); ╨┐╨╛╤Б╨╗╨╡ ╨╛╨┤╨╛╨▒╤А╨╡╨╜╨╕╤П тАФ ╨╢╨╕╨▓╨╛╨╣ reload. ╨С╨╗╨╛╨║
  `[PLUGIN CAPABILITIES]` ╨╜╨╡ ╨┤╨╛╨▒╨░╨▓╨╗╤П╨╡╤В╤Б╤П ╨┐╤А╨╕ ╤Б╤Г╨╢╨╡╨╜╨╜╨╛╨╝ ╨┤╨╛╤З╨╡╤А╨╜╨╡╨╝ allowlist'╨╡.
- **╨в╨╡╤Б╤В╤Л** тАФ `tests/plugin-*.test.ts` (╨╛╤Б╨╜╨╛╨▓╨╜╨╛╨╣ ╨╜╨░╨▒╨╛╤А),
  `tests/plugins/web-ui-bridge.test.ts`, `tests/webui-ui-block-*.test.ts`,
  `tests/plugin-settings-*.test.ts`; e2e тАФ `tests/e2e/web-plugins.e2e-test.ts`
  (╨▓╨╜╨╡ `bun test`). ╨Т╨╜╨╡╤И╨╜╨╕╨╡ ╨┐╨╗╨░╨│╨╕╨╜╤Л ╨┤╨╡╤А╨╢╨░╤В ╤В╨╡╤Б╤В╤Л ╤А╤П╨┤╨╛╨╝ ╤Б╨╛ ╤Б╨▓╨╛╨╕╨╝ ╨║╨╛╨┤╨╛╨╝;
  `MMA_CONFIG_DIR` ╨╕╨╖╨╛╨╗╨╕╤А╤Г╨╡╤В ╨║╨╛╨╜╤Д╨╕╨│.

**Harness inspection (H18)** тАФ `mma harness show [--session <id>] [--json]`,
`mma harness diff <a> <b>`, `mma harness validate` expose the actual system prompt,
tool schemas and request parameters; `llm_request` carries `purpose` so the main
call is selected by contract. `validate` is wired into `bun run quality`.

**Build composition (BC0тАУBC4)** тАФ declarative `.mma/build.yaml`, ordered config
patches with provenance/rollback (`mma build describe|validate|apply|rollback`),
edition manifests selecting module/tool/plugin/command sets; `bun run build:edition
--edition core-only` stages a core-only artifact. Signed remote policy fails closed.
Build events `build_applied`/`build_rolled_back` land in `session.jsonl`.

**Service authz** тАФ `mma serve` can validate a signed principal token and enforce
per-route scopes from the token instead of client headers (opt-in
`service.authz.enforce`, audited 401/403).

**Prompt 0.26.2** тАФ v3 splits the executable tool contract from the locked catalog;
startup tool set is narrow, hidden tools are taught via `enable_tools`, full set only
at `promptProfile: "large"`. One budget ruler + startup token accounting; project map
is lazy (`project_map` with `action:"map"`, `focus=<path>`), not preloaded. Skills
auto-load before the first LLM call when the turn matches a description.
Compact-core тЙд910 tokens still applies.

**Documents 0.26.3** тАФ BM25 with RU/EN stemming in `document_find`; PDF page
citations `(p.N)`, `pages:<from>-<to>` continuation, background indexing for 50+
folders (`document_index action=status/cancel`), honest `meta.degraded`.

**New architectural rule** тАФ ship the guard with it (`tests/arch/*`, `tests/output/*`);
a rule without a check dies by the next big change (AGENTS.md rule 5).

**System prompt edit** тАФ text lives in `src/core/system-prompt-render.ts`
(`system-prompt.ts` is a barrel). Keep compact-core тЙд910 tokens
(`tests/core/system-prompt-compact.test.ts`) and тЙд120 chars per runtime line;
update the golden snapshot deliberately with `bun test -u tests/core/system-prompt-compact.test.ts`.
Guard phrase-locked strings in `tests/core/bootstrap.test.ts`. Compound lines with
`+` are fine for source length but not for the runtime line guard.

**session.jsonl format change** тАФ even an additive optional field counts as a
contract change: write the spec first, then update both `src/modules/session/log-types.ts`
and `src/core/session-log-telemetry.ts` plus the emitting site.

## Hard constraints (guards will fail you)

- Every `src/**/*.ts` тЙд 300 lines; `.arch-allowlist.json` is empty and only shrinks.
- No direct `console.*`/`process.*.write` in `src/` тАФ emit `OutputEvent` on `OutputBus`.
- No `as any`. No boxed panels in chat output; tool names never shown to the user
  (only `tool.friendly.*`); one action glyph `тЧЗ` тАФ canon in `docs/design/ui/STYLE.md`.
- i18n: every user-visible string through `t()`.
- No inline `<script>` in web UI HTML; scripts live in `theme.js`/ESM modules тАФ
  `tests/webui-csp-inline-script.test.ts`.
- Plugin UI is data (`UiNode`) only; no per-plugin HTML/JS/CSS injected into `mma web`.
- Versions are `0.x.y` only (beta); `1.0.0` fails `tests/version-beta.test.ts`.
- Protected paths (`.git/`, `.env*`, keys, `.npmrc`, `.netrc`) are always-on.

## Testing conventions

- vitest via `bun test`; **never `vi.mock`** in agent tests (Bun makes it global to
  the process) тАФ use seams: `ToolContext.agentFactory`, `criticOverride`, `finalAudit`.
- Anything that writes config тЖТ set `MMA_CONFIG_DIR` to a temp dir; never touch real
  `~/.mma`.
- Long commands (dev server, `mma web`, watchers) start with `background: true`;
  readiness-poll with a small cap; kill by exact PID after the check.
- Playwright (`bun run test:e2e`) only on explicit user request. The `browse`
  tools are fine for a live UI check when the user asks to check in the browser.
- Plugin tests: `tests/plugin-*.test.ts`, `tests/plugins/web-ui-bridge.test.ts`,
  UI-block `tests/webui-ui-block-*.test.ts`, settings `tests/plugin-settings-*.test.ts`;
  e2e тАФ `tests/e2e/web-plugins.e2e-test.ts`. External plugins keep tests next to
  their code; `MMA_CONFIG_DIR` isolates config writes.

## Live mma web via `browse` (verified selectors)

Ask for the port; the local/dev stand uses `http://localhost:4319/`
(`docs/agents/testing.md`); the docker stand is `http://<host>:7334/?token=тАж`
(see AGENTS.md). Open a **new**
tab with `browse.navigate({ url, id: "..." })` and keep the returned `tab` id
for every call; close it with `browse.tabs({ action: "close", tab })` when done.
Do not take over tabs the user lent you.

| Goal | Selector / action |
| --- | --- |
| Open a session | `http://localhost:<port>/?session=<sessionId>` |
| New chat | click `role=button[name="╨╜╨╛╨▓╤Л╨╣ ╤З╨░╤В"]` тЖТ URL becomes `?session=<new id>` |
| Send a prompt | `browse.fill({ selector: "#inp", value })` then `browse.press({ selector: "#inp", key: "Enter" })` |
| Feed / messages | `.feed` inside `#msgs`; step groups `.group-sum` + `.group-detail.hidden` |
| Wait for the run | `browse.wait_for({ selector: ".rail-wrap", state: "hidden", timeout: 240000 })` (the status rail above the composer; the feed no longer renders a `.busy` row) |
| Wait for critic | `browse.wait_for({ selector: ".critic-block", timeout: 240000 })` |
| Critic block | `.critic-block > button.think-h` + `.critic-body.hidden`; `aria-expanded` flips on click via the delegated handler on `#msgs` |
| Retract notice | `.retract-block` (button `think-h`) |
| Sessions menu | button ┬л╨▓╤Б╨╡ ╤Б╨╡╤Б╤Б╨╕╨╕┬╗; copy id тАФ ┬л╤Б╨║╨╛╨┐╨╕╤А╨╛╨▓╨░╤В╤М ID ╤Б╨╡╤Б╤Б╨╕╨╕┬╗ |
| Sidebar tabs | `role=tablist "sidebar"` тЖТ ┬л╨б╨╡╤Б╤Б╨╕╤П┬╗, ┬л╨д╨░╨╣╨╗╤Л┬╗, ┬л╨Ш╨╖╨╝╨╡╨╜╨╡╨╜╨╕╤П┬╗, ┬л╨Я╤А╨╛╤Ж╨╡╤Б╤Б╤Л┬╗, ┬л╨б╤Г╨▒╨░╨│╨╡╨╜╤В╤Л┬╗; Plugins тАФ `Alt+6` |
| Plugin UI block | `.ublock`; hidden siblings under `тЖ│ N ╨▒╨╗╨╛╨║╨╛╨▓ ┬╖ ╨┐╨╛╨║╨░╨╖╨░╤В╤М` in `.ublock-rest`; buttons `.ublock-actions button` тЖТ `POST /api/ui/action` |
| Queue / send mode | `.queue-item` during a turn; composer hint toggles ┬л╨▓ ╨╛╤З╨╡╤А╨╡╨┤╤М┬╗ / ┬л╨▓ ╤Е╨╛╨┤┬╗ (`aria-pressed`) |
| Mid-turn steering | injected message marked `[data-steer-id]`; `POST /api/message` тЖТ `202 { steered: true }` |

Gotchas learned the hard way:

- `browse.eval` runs in an **isolated world** by default: a dynamic
  `import('/js/store.js')` there gets a fresh module with empty `tabs`. Use
  `world: "main"` to read the app's live store, or inject a test SSE event via
  `import('/js/feed/critic-block.js').then(m => m.onCritic(report, sessionId))`.
- Assets are served straight from `src/`, but a page already loaded keeps its
  old JS in memory. After editing assets, **reload/navigate the tab** and verify
  with `fetch('/js/feed/<file>.js')` containing a marker string before judging
  the UI. A real run started before the reload will render with the old code.
- Synthetic `onCritic()` is a UI check only тАФ say so explicitly; a real verdict
  needs an actual turn. The session log does not replay `critic` into the feed,
  so an old session shows no critic block until a new run happens.
- Check DOM state, not just classes: `getComputedStyle(body).display === "none"`
  proves the body is really hidden. For an empty ┬л+┬╗ group, count `.group-sum`
  whose `.parts` text is blank.

## Traps

- Running `mma` outside the repo hits the **global install**; run from repo root and
  verify the version in the `Environment: тАж mma <version>` banner against `package.json`.
- `bunfig.toml` excludes `tests/integration/**` from `bun test`; a test placed there
  silently never runs. Put it in `tests/` or run `bun run test:integration`.
- A guard may read a re-export shim, not the file you edited: e.g.
  `tests/core/system-prompt-line-length.test.ts` reads `src/core/system-prompt.ts`
  while prompt strings live in `src/core/system-prompt-render.ts`. Check what the
  guard actually reads before trusting it.
- `CHANGELOG.md`: not one line without an explicit user command тАФ not for a fix,
  test, spec or refactor (AGENTS.md rule 10). Use `bun run changelog:add` only on request.
- Disabling a plugin тЙа sandbox: module code already ran; `permissions` is display-only.
- `docs/plugins.md:389` claims plugin tools are `alwaysOn` by default тАФ the code and
  `tests/plugin-tools.test.ts` say **false**; the comment in `src/modules/types.ts:190-194`
  is stale too. Truth: `src/modules/plugins/tool-defs.ts:73` and
  `tests/plugin-tools.test.ts:57-60`. Set it explicitly when it matters.
- Plugin tool name in the model-facing schema is `plugin__<name>__<tool>`, not the
  local `name`; hook `call.name` for UI should use that registry name.
- Built-in plugin `angular11` was removed in 0.26.3; external plugins are unaffected.
- `gh-pages/` is intentionally excluded from gates.
- Three i18n keys exist only in `ru.json` (`cli.config_value`, `cli.show_secrets`,
  `cli.context_size_arg`) тАФ never add new ones.
- Debt must be registered in `docs/agents/debt.md` with id/reason/exit-criterion/
  trigger, and marked `DEBT(<id>)` at the code site тАФ pay-once, no silent re-deferral.

## Release

Only on explicit user decision: update `CHANGELOG.md` + `package.json` (PATCH for
fixes/i18n/docs/tests, MINOR for new commands/tools/modules/keys/skills) тЖТ merge
`dev` тЖТ `master` (plain merge) тЖТ tag `vX.Y.Z` on master; CI builds 5-platform
artifacts (`build:edition` adds a core-only artifact). No npm publish, no gitea
mirror. Versions are `0.x.y` only (beta). Supply-chain gates include `bun audit`
and the lockfile pre-commit guard.

Channels are not mixed: stable tag `vX.Y.Z` only from `master`/`vX_Y_Z`;
pre-tag `vX.Y.Z-pre.N` only from the rolling `pre` branch (recreated from the
release branch each cycle); `package.json` always holds a clean `X.Y.Z`.
`tests/arch/release-branches.test.ts` guards the branchтЖФtag invariant.
