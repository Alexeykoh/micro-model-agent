/** Привязка managed-политики на boot (BC3) и сигнал отказа в app.jsonl. */
import type { Logger } from "../../logger/app-logger";
import { t } from "../../i18n/index";
import { loadManagedPolicyAtBoot, policyPublicKey } from "../../modules/build/policy-load";
import { managedModelRejection } from "../../modules/build/policy-runtime";

export function applyManagedPolicyAtBoot(input: {
  configDir: string;
  projectDir: string;
  logger: Logger;
  model?: string;
}): void {
  const policy = loadManagedPolicyAtBoot({
    configDir: input.configDir,
    projectDir: input.projectDir,
    publicKeyPem: policyPublicKey(),
  });
  if (input.model) {
    const blocked = managedModelRejection(input.model);
    if (blocked) {
      throw new Error(t("cli.model_policy_denied", { name: input.model, reason: blocked }));
    }
  }
  if (!policy.audit) return;
  input.logger.logSilent("warn", `managed policy degraded: ${policy.audit.message}`, {
    signal: "config_degraded",
    source: "module:build",
    operation: policy.audit.operation,
    kind: "degraded",
    cause: policy.audit.reason,
    recoverable: true,
  });
}
