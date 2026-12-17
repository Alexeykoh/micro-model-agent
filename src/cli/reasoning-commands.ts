// Диагностика reasoning: только `mma reasoning verify`, без влияния на агента.
import type { Command } from "commander";
import { t } from "../i18n/index";
import { getDefaultChannel } from "../output";

/** `mma reasoning verify [--json]` — эмпирика как диагностика (INV-R13). */
export function buildReasoningCommands(program: Command): void {
  const reasoning = program.command("reasoning").description(t("cli.reasoning_command"));
  reasoning
    .command("verify")
    .description(t("cli.reasoning_verify"))
    .option("--json", t("cli.json"))
    .action(async (opts: { json?: boolean }) => {
      const out = getDefaultChannel();
      const { bootstrap } = await import("../core/bootstrap");
      const { activeProviderEndpoint } = await import("../modules/providers/manager");
      const { BUILTIN_PROVIDERS } = await import("../modules/providers/presets");
      const { resolveModelCapabilities } = await import("../modules/providers/capabilities");
      const { discoverCapabilities } = await import("../core/agent/provider-probes");
      const { createProvider } = await import("../modules/providers/create");
      const { verifyReasoningSupport } = await import("../modules/reasoning/probe");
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
