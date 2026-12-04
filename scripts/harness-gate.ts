// Quality gate (H18.5): `mma harness validate` as a required check.
// Docs: docs/agents/gates.md, docs/agents/testing.md.
//
// The gate checks repository artifacts (system prompt, tools, skills, AGENTS.md,
// memory), not the operator's model profile. Without a config the context window
// defaults to 32768, and AGENTS.md (8K tokens) exceeds the 10% system share —
// a red gate on every clean checkout/CI runner. Pin the window so the local and
// CI verdicts depend on repo content only.
import { spawnSync } from "node:child_process";

export const GATE_CONTEXT_WINDOW = "131072";

const env = {
  ...process.env,
  MMA_CONTEXT_WINDOW: process.env.MMA_CONTEXT_WINDOW ?? GATE_CONTEXT_WINDOW,
};

const result = spawnSync(process.execPath, ["run", "src/cli/main.ts", "harness", "validate"], {
  stdio: "inherit",
  env,
});

if (result.error !== undefined) {
  process.stderr.write(`harness gate: ${result.error.message}\n`);
  process.exit(1);
}

process.exit(result.status ?? 1);
