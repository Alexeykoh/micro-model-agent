/**
 * Managed-политика в точке исполнения (BC3, INV-9/10).
 *
 * Здесь, а не в хендлерах: read-only блокирует мутирующие возможности
 * (`fs:write/any`, `proc`, `net`, `mem`, `subagent`); enforce дополнительно
 * применяет `tools.deny`/`tools.allow` поверх локального allowlist. Отказ
 * пишется в существующий диагностический сток сессии (`tool_degraded`).
 */
import { t } from "../i18n/index";
import { toolVerdictFor, type ToolPolicyBlock } from "../modules/build/policy-runtime";
import type { ToolCall, ToolContext, ToolDefinition, ToolResult } from "./types";
import type { ToolCapability } from "./security-decl";

/** Мутирующая возможность: в read-only такие тулы не исполняются. */
export function isMutatingCapability(caps: readonly ToolCapability[]): boolean {
  return caps.some(
    (cap) =>
      ("fs" in cap && (cap.fs === "write" || cap.fs === "any")) ||
      "proc" in cap ||
      "net" in cap ||
      "mem" in cap ||
      "subagent" in cap,
  );
}

function blockReason(kind: ToolPolicyBlock | "read-only", name: string): string {
  if (kind === "read-only") return t("tool.managed_read_only", { name });
  if (kind === "denied") return t("tool.managed_denied", { name });
  return t("tool.managed_not_allowed", { name });
}

function block(
  ctx: ToolContext,
  call: ToolCall,
  kind: ToolPolicyBlock | "read-only",
): ToolResult {
  const reason = blockReason(kind, call.name);
  ctx.onDiagnostic?.({
    source: "module:build",
    operation: "build.policy_tool",
    kind: "blocked",
    cause: `${call.name}: ${kind}`,
    recoverable: false,
  });
  return { success: false, output: reason, toolCallId: call.id };
}

/** Отказ managed-политики до хендлера или `null`. */
export function managedPolicyRejection(
  ctx: ToolContext,
  tool: ToolDefinition,
  call: ToolCall,
): ToolResult | null {
  const policy = ctx.managedPolicy;
  if (!policy) return null;
  if (policy.mode === "read-only" && isMutatingCapability(tool.security?.caps ?? [])) {
    return block(ctx, call, "read-only");
  }
  if (policy.mode === "enforce") {
    const verdict = toolVerdictFor(policy, call.name);
    if (verdict) return block(ctx, call, verdict);
  }
  return null;
}
