// `mma harness show|diff` (H18.3): read-only представление эффективного
// харнесса. Спека — docs/specs/2026-12-01-harness-inspect-design.md §2/§5/§6.
//
// `--json` — глобальный флаг программы (`-j, --json` в commands.ts), читаем
// `program.opts().json`; второй одноимённой опции у подкоманды нет. Это
// top-level команда: `sessionNeededFor` для неё = false, сессия не создаётся.
import type { Command } from "commander";
import { bootstrap } from "../core/bootstrap";
import { t } from "../i18n/index";
import { getDefaultChannel, writeMachineJson } from "../output";
import {
  diffHarnessViews,
  validateHarness,
  type HarnessValidateInput,
  type HarnessView,
} from "../modules/harness";
import { errMsg } from "../utils/error";
import { fail, setExitCode } from "./exit-code";
import { collectLiveHarnessFrom, HarnessSourceError, loadSessionHarnessView } from "./harness-live";
import { collectValidateInputFrom, collectLiveValidateInput } from "./harness-validate-live";
import { renderHarnessShow } from "./harness-render";
import { renderHarnessDiff } from "./harness-diff-render";
import { renderHarnessValidate } from "./harness-validate-render";

/** Куда печатать: подменяется в тестах, без глобального канала. */
export interface HarnessCommandOutput {
  line(text: string): void;
  json(value: unknown): void;
}

/** Зависимости команд — шов для тестов без bootstrap и FS. */
export interface HarnessCommandDeps {
  output: HarnessCommandOutput;
  fail: (message: string, code?: number) => void;
  loadLive: () => Promise<HarnessView>;
  loadSession: (token: string) => Promise<HarnessView>;
  /** Источники для `validate`; по умолчанию — файлы и живой bootstrap. */
  loadValidateInput?: () => Promise<HarnessValidateInput>;
  /** Код возврата `validate`; в тестах подменяется, чтобы не трогать процесс. */
  setExitCode?: (code: number) => void;
}

/** Боевые зависимости: один bootstrap на вызов `diff live <id>` / `validate`. */
export function defaultHarnessDeps(): HarnessCommandDeps {
  let boot: ReturnType<typeof bootstrap> | undefined;
  const getBoot = (): ReturnType<typeof bootstrap> => (boot ??= bootstrap());
  return {
    output: {
      line: (text) => getDefaultChannel().writeLine(text),
      json: (value) => writeMachineJson(value),
    },
    fail,
    loadLive: async () => (await collectLiveHarnessFrom(await getBoot())).view,
    loadSession: async (token) => loadSessionHarnessView((await getBoot()).sessionManager, token),
    loadValidateInput: async () => collectValidateInputFrom(await getBoot()),
    setExitCode,
  };
}

/** `live` — текущая сборка; всё остальное — токен сессии. */
async function loadSource(deps: HarnessCommandDeps, token: string): Promise<HarnessView> {
  return token === "live" ? deps.loadLive() : deps.loadSession(token);
}

/** Usage/IO — всегда exit 2; `show`/`diff` код 1 не возвращают (§6). */
function reportSourceError(error: unknown, deps: HarnessCommandDeps): void {
  if (error instanceof HarnessSourceError) {
    if (error.code === "not_found") {
      deps.fail(t("cli.harness.err_not_found", { id: error.detail }), 2);
      return;
    }
    if (error.code === "ambiguous") {
      deps.fail(
        t("cli.harness.err_ambiguous", {
          id: error.detail,
          candidates: error.candidates.join(", "),
        }),
        2,
      );
      return;
    }
    if (error.code === "unreadable") {
      deps.fail(t("cli.harness.err_unreadable", { id: error.detail }), 2);
      return;
    }
    deps.fail(t("cli.harness.err_empty", { id: error.detail }), 2);
    return;
  }
  deps.fail(t("cli.harness.err_io", { error: errMsg(error) }), 2);
}

function isJson(program: Command): boolean {
  return program.opts<{ json?: boolean }>().json === true;
}

/** Регистрирует `mma harness` и подкоманды show/diff. */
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
      try {
        const view = await loadSource(deps, opts.session ?? "live");
        if (isJson(program)) {
          deps.output.json(view);
          return;
        }
        for (const line of renderHarnessShow(view, t)) deps.output.line(line);
      } catch (error) {
        reportSourceError(error, deps);
      }
    });

  harness
    .command("diff")
    .argument("<a>", t("cli.harness.source_arg"))
    .argument("<b>", t("cli.harness.source_arg"))
    .description(t("cli.harness.diff_description"))
    .addHelpText("after", `\n${t("cli.harness.json_help")}`)
    .action(async (a: string, b: string) => {
      try {
        const [before, after] = await Promise.all([loadSource(deps, a), loadSource(deps, b)]);
        const diff = diffHarnessViews(before, after);
        if (isJson(program)) {
          deps.output.json(diff);
          return;
        }
        for (const line of renderHarnessDiff(diff, t)) deps.output.line(line);
      } catch (error) {
        reportSourceError(error, deps);
      }
    });

  harness
    .command("validate")
    .description(t("cli.harness.validate_description"))
    .addHelpText("after", `\n${t("cli.harness.json_help")}`)
    .action(async () => {
      try {
        const input = await (deps.loadValidateInput ?? collectLiveValidateInput)();
        const report = validateHarness(input);
        if (isJson(program)) {
          deps.output.json(report);
        } else {
          for (const line of renderHarnessValidate(report, t)) deps.output.line(line);
        }
        // Отчёт уже в stdout: провал — код 1 без fail() (иначе текст уйдёт в stderr, §6).
        (deps.setExitCode ?? setExitCode)(report.ok ? 0 : 1);
      } catch (error) {
        reportSourceError(error, deps);
      }
    });
}
