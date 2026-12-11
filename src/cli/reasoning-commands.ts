// Диагностика reasoning: только `mma reasoning verify`, без влияния на агента.
import type { Command } from "commander";
import { bootstrap } from "../core/bootstrap";
import { t } from "../i18n/index";
import { getDefaultChannel } from "../output";
import { activeProviderEndpoint } from "../modules/providers/manager";
import { BUILTIN_PROVIDERS } from "../modules/providers/presets";
import { resolveModelCapabilities } from "../modules/providers/capabilities";
import { discoverCapabilities } from "../core/agent/provider-probes";
import { createProvider } from "../modules/providers/create";
import { verifyReasoningSupport } from "../modules/reasoning/probe";

/** `mma reasoning verify [--json]` — эмпирика как диагностика (INV-R13). */
export function buildReasoningCommands(program: Command): void {
  const reasoning = program.command("reasoning").description(t("cli.reasoning_command"));
  reasoning
    .command("verify")
    .description(t("cli.reasoning_verify"))
    .option("--json", t("cli.json"))
    .action(async (opts: { json?: boolean }) => {
      const out = getDefaultChannel();
      const { config } = await bootstrap();
      const endpoint = activeProviderEndpoint(config.provider);
      const discovered = await discoverCapabilities(endpoint, config.model);
      const preset = BUILTIN_PROVIDERS.find((p) => p.type === endpoint.type)?.capabilities;
      const caps = resolveModelCapabilities(
        preset,
        discovered.capabilities,
        config.modelCapabilities?.[config.model],
      );
      const strategy = caps.reasoningStrategy ?? "none";
      const provider = createProvider(endpoint.type, {
        model: config.model,
        baseUrl: endpoint.baseUrl,
        apiKey: endpoint.apiKey,
        contextWindow: config.contextWindow,
        // Zen/Go требуют session-заголовок для маршрутизации (как off-проба).
        getSessionId: () => `mma-reasoning-verify-${process.pid}`,
        capabilities: {
          reasoningStrategy: strategy,
          reasoningOff: caps.reasoningOff,
          reasoningLevels: caps.reasoningLevels,
          reasoningField: caps.reasoningField,
        },
      });
      const result = await verifyReasoningSupport(provider, strategy);
      if (!result) {
        out.writeLine(t("cli.reasoning_verify_failed", { error: "transient" }));
        return;
      }
      if (opts.json) {
        out.writeLine(JSON.stringify({ model: config.model, strategy, ...result }));
        return;
      }
      out.writeLine(t("cli.reasoning_verify_off", { chars: result.offChars }));
      out.writeLine(t("cli.reasoning_verify_on", { chars: result.onChars }));
      out.writeLine(
        t("cli.reasoning_verify_supported", {
          honored: result.offChars === 0 ? "yes" : "no",
        }),
      );
    });
}
