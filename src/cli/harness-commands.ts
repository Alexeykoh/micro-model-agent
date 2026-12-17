// `mma harness show|diff` (H18.3): read-only представление эффективного
// харнесса. Спека — docs/specs/2026-12-01-harness-inspect-design.md §2/§5/§6.
//
import type { Command } from "commander";
import type { BootstrapResult } from "../core/bootstrap";
import type { HarnessValidateInput, HarnessView } from "../modules/harness";
import { t } from "../i18n/index";
import { getDefaultChannel, writeMachineJson } from "../output";
import { fail, setExitCode } from "./exit-code";

export interface HarnessCommandOutput {
  line(text: string): void;
  json(value: unknown): void;
}

export interface HarnessCommandDeps {
  output: HarnessCommandOutput;
  fail: (message: string, code?: number) => void;
  loadLive: () => Promise<HarnessView>;
  loadSession: (token: string) => Promise<HarnessView>;
  loadValidateInput?: () => Promise<HarnessValidateInput>;
  setExitCode?: (code: number) => void;
}

export function defaultHarnessDeps(): HarnessCommandDeps {
  let boot: BootstrapResult | undefined;
  const getBoot = async () => {
    if (!boot) {
      const { bootstrap } = await import("../core/bootstrap");
      boot = await bootstrap();
    }
    return boot;
  };
  return {
    output: {
      line: (text) => getDefaultChannel().writeLine(text),
      json: (value) => writeMachineJson(value),
    },
    fail,
    loadLive: async () => {
      const { collectLiveHarnessFrom } = await import("./harness-live");
      return (await collectLiveHarnessFrom(await getBoot())).view;
    },
    loadSession: async (token) => {
      const { loadSessionHarnessView } = await import("./harness-live");
      return loadSessionHarnessView((await getBoot()).sessionManager, token);
    },
    loadValidateInput: async () => {
      const { collectValidateInputFrom } = await import("./harness-validate-live");
      return collectValidateInputFrom(await getBoot());
    },
    setExitCode,
  };
}

async function loadSource(deps: HarnessCommandDeps, token: string): Promise<HarnessView> {
  return token === "live" ? deps.loadLive() : deps.loadSession(token);
}

function isJson(program: Command): boolean {
  return program.opts<{ json?: boolean }>().json === true;
}

export function buildHarnessCommands(
  program: Command,
  deps: HarnessCommandDeps = defaultHarnessDeps(),
): void {
  const harness = program.command("harness").description(t("cli.harness.description"));

  harness
    .command("show")
    .description(t("cli.harness.show_description"))
    .option("--session <id>", t("cli.harness.session_option"))
    .addHelpText("after", `\n${t("cli.harness.json_help")}`)
    .action(async (opts: { session?: string }) => {
      const { HarnessSourceError } = await import("./harness-live");
      const { renderHarnessShow } = await import("./harness-render");
      const { errMsg } = await import("../utils/error");
      try {
        const view = await loadSource(deps, opts.session ?? "live");
        if (isJson(program)) {
          deps.output.json(view);
          return;
        }
        for (const line of renderHarnessShow(view, t)) deps.output.line(line);
      } catch (error) {
        if (error instanceof HarnessSourceError) {
          if (error.code === "not_found") { deps.fail(t("cli.harness.err_not_found", { id: error.detail }), 2); return; }
          if (error.code === "ambiguous") { deps.fail(t("cli.harness.err_ambiguous", { id: error.detail, candidates: error.candidates.join(", ") }), 2); return; }
          if (error.code === "unreadable") { deps.fail(t("cli.harness.err_unreadable", { id: error.detail }), 2); return; }
          deps.fail(t("cli.harness.err_empty", { id: error.detail }), 2); return;
        }
        deps.fail(t("cli.harness.err_io", { error: errMsg(error) }), 2);
      }
    });

  harness
    .command("diff")
    .argument("<a>", t("cli.harness.source_arg"))
    .argument("<b>", t("cli.harness.source_arg"))
    .description(t("cli.harness.diff_description"))
    .addHelpText("after", `\n${t("cli.harness.json_help")}`)
    .action(async (a: string, b: string) => {
      const { diffHarnessViews } = await import("../modules/harness");
      const { HarnessSourceError } = await import("./harness-live");
      const { renderHarnessDiff } = await import("./harness-diff-render");
      const { errMsg } = await import("../utils/error");
      try {
        const [before, after] = await Promise.all([loadSource(deps, a), loadSource(deps, b)]);
        const diff = diffHarnessViews(before, after);
        if (isJson(program)) {
          deps.output.json(diff);
          return;
        }
        for (const line of renderHarnessDiff(diff, t)) deps.output.line(line);
      } catch (error) {
        if (error instanceof HarnessSourceError) {
          if (error.code === "not_found") { deps.fail(t("cli.harness.err_not_found", { id: error.detail }), 2); return; }
          if (error.code === "ambiguous") { deps.fail(t("cli.harness.err_ambiguous", { id: error.detail, candidates: error.candidates.join(", ") }), 2); return; }
          if (error.code === "unreadable") { deps.fail(t("cli.harness.err_unreadable", { id: error.detail }), 2); return; }
          deps.fail(t("cli.harness.err_empty", { id: error.detail }), 2); return;
        }
        deps.fail(t("cli.harness.err_io", { error: errMsg(error) }), 2);
      }
    });

  harness
    .command("validate")
    .description(t("cli.harness.validate_description"))
    .addHelpText("after", `\n${t("cli.harness.json_help")}`)
    .action(async () => {
      const { HarnessSourceError } = await import("./harness-live");
      const { collectLiveValidateInput } = await import("./harness-validate-live");
      const { validateHarness } = await import("../modules/harness");
      const { renderHarnessValidate } = await import("./harness-validate-render");
      const { errMsg } = await import("../utils/error");
      try {
        const input = await (deps.loadValidateInput ?? collectLiveValidateInput)();
        const report = validateHarness(input);
        if (isJson(program)) {
          deps.output.json(report);
        } else {
          for (const line of renderHarnessValidate(report, t)) deps.output.line(line);
        }
        (deps.setExitCode ?? setExitCode)(report.ok ? 0 : 1);
      } catch (error) {
        if (error instanceof HarnessSourceError) {
          if (error.code === "not_found") { deps.fail(t("cli.harness.err_not_found", { id: error.detail }), 2); return; }
          if (error.code === "ambiguous") { deps.fail(t("cli.harness.err_ambiguous", { id: error.detail, candidates: error.candidates.join(", ") }), 2); return; }
          if (error.code === "unreadable") { deps.fail(t("cli.harness.err_unreadable", { id: error.detail }), 2); return; }
          deps.fail(t("cli.harness.err_empty", { id: error.detail }), 2); return;
        }
        deps.fail(t("cli.harness.err_io", { error: errMsg(error) }), 2);
      }
    });
}
