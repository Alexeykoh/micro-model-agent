// Точка входа CLI: parse, маршрут веток (web/serve, one-shot, REPL), ранняя локаль.
import { existsSync, readFileSync } from "fs";
import { join, dirname } from "path";

async function main(): Promise<void> {
  // Лёгкий путь для --help/--version: без тяжёлых импортов (bootstrap, Repl, etc.)
  const lightArgv = process.argv.slice(2);
  const isLight =
    lightArgv.includes("--help") ||
    lightArgv.includes("-h") ||
    lightArgv.includes("--version") ||
    lightArgv.includes("-V");
  if (isLight) {
    // --version можно отдать без commander, напрямую
    const isVersionOnly =
      (lightArgv.includes("--version") || lightArgv.includes("-V")) &&
      !lightArgv.includes("--help") &&
      !lightArgv.includes("-h");
    if (isVersionOnly) {
      try {
        const { readMmaVersion } = await import("../core/version");
        const { formatReleaseVersion } = await import("../core/release-codenames");
        const { getDefaultChannel } = await import("../output");
        getDefaultChannel().writeLine(formatReleaseVersion(readMmaVersion()));
        return;
      } catch {
        // fallback to commander path
      }
    }
    // help path: minimal locale setup, then commander handles output
    try {
      const { setLocale } = await import("../i18n/index");
      const { globalMmaDir } = await import("../config/paths");
      let locale: string | undefined = process.env["MMA_LOCALE"];
      if (!locale) {
        const dir = globalMmaDir();
        for (const p of [join(dir, "config", "core.json"), join(dir, "config.json")]) {
          try {
            const parsed = JSON.parse(readFileSync(p, "utf-8"));
            if (typeof parsed.locale === "string") {
              locale = parsed.locale;
              break;
            }
          } catch {
            /* missing/invalid */
          }
        }
      }
      setLocale(locale ?? "en");
    } catch {
      // ignore locale errors on light path
    }
    const { createProgram } = await import("./commands");
    const p = await createProgram();
    p.parse(process.argv);
    return;
  }

  const { installCrashHandlers } = await import("../core/crash-handler");
  installCrashHandlers();

  if (process.platform === "win32") {
    try {
      process.stdout.setDefaultEncoding?.("utf8");
      process.stderr.setDefaultEncoding?.("utf8");
    } catch {
      // ignore
    }
  }

  const { getDefaultChannel } = await import("../output");
  const { setLogsToStderr } = await import("../output");
  const { t, setLocale } = await import("../i18n/index");
  const { pc } = await import("../ui/colors");
  const { closestCommand } = await import("./command-suggest");
  const { globalMmaDir } = await import("../config/paths");
  const { MMA_ENV, readEnv } = await import("../config/env");
  const { applyLogVisibility } = await import("./log-visibility");

  function resolveEarlyLocale(): string | undefined {
    const env = readEnv("LOCALE");
    if (env) return env;
    const dir = globalMmaDir();
    for (const p of [join(dir, "config", "core.json"), join(dir, "config.json")]) {
      try {
        const parsed = JSON.parse(readFileSync(p, "utf-8"));
        if (typeof parsed.locale === "string") return parsed.locale;
      } catch {
        /* missing/invalid */
      }
    }
    return undefined;
  }

  getDefaultChannel();
  setLocale(resolveEarlyLocale() ?? "en");

  const { createProgram } = await import("./commands");
  const program = await createProgram();

  const valueOpts = new Set(["-d", "--dir", "--reasoning", "--daemon"]);
  const argv = process.argv.slice(2);
  let firstPositional: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("-")) {
      if (valueOpts.has(a)) i++;
      continue;
    }
    firstPositional = a;
    break;
  }
  const onboardingStart =
    firstPositional === "meet" ? "meet" : firstPositional === "agents" ? "init" : null;
  const commandNames = new Set(program.commands.map((c) => c.name()));
  const schedulerHosts = new Set(["serve", "web", "meet", "agents"]);

  const { setOneShotMode, setSchedulerHostMode, setSessionAutocreate, applyReasoningCliOverride } =
    await import("../core/bootstrap");

  if (firstPositional && !onboardingStart) {
    setOneShotMode(true);
    if (!schedulerHosts.has(firstPositional)) setSchedulerHostMode(false);
  }
  const { sessionNeededFor } = await import("./command-scope");
  setSessionAutocreate(sessionNeededFor(firstPositional, commandNames));

  if (firstPositional && commandNames.has(firstPositional) && !onboardingStart) {
    setLogsToStderr(true);
  }

  program.parse(process.argv);

  const opts = program.opts();
  const noAgentsMd = opts.agentsMd === false;
  const projectDir = opts.dir;
  const exitOnComplete = opts.exitOnComplete === true;
  const jsonOpt = opts.json === true;
  const reasoningLevel = opts.reasoning as string | undefined;
  const verboseOpt = opts.verbose === true;
  const contextLog = opts.contextLog === true;

  applyLogVisibility(verboseOpt);

  const { dispatchLongRunningCommand } = await import("./main-web");
  if (await dispatchLongRunningCommand(program, { projectDir, noAgentsMd })) {
    return;
  }

  const daemonUrl = typeof opts.daemon === "string" ? opts.daemon : undefined;
  if (daemonUrl) {
    const daemonPrompt =
      program.args.length > 0 && !onboardingStart ? program.args.join(" ") : "";
    if (daemonPrompt.trim()) {
      const { runDaemonOneShot } = await import("./daemon-oneshot");
      await runDaemonOneShot({ url: daemonUrl, prompt: daemonPrompt, json: jsonOpt });
      return;
    }
    const { runDaemonRepl } = await import("./daemon-repl");
    await runDaemonRepl({ url: daemonUrl });
    return;
  }

  const isSubcommand =
    program.args.length > 0 && commandNames.has(program.args[0]) && !onboardingStart;

  if (isSubcommand) {
    return;
  }

  if (program.args.length > 0 && !onboardingStart) {
    const suggestion = closestCommand(program.args[0], [...commandNames]);
    if (suggestion && suggestion !== program.args[0]) {
      getDefaultChannel().writeLine(
        pc.yellow(`${t("cli.unknown_command", { input: program.args[0], suggestion })}`),
        "stderr",
      );
      process.exit(2);
    }
  }

  if (program.args.length > 0 && !onboardingStart) {
    const { runOneShot } = await import("./main-oneshot");
    await runOneShot({
      prompt: program.args.join(" "),
      projectDir,
      noAgentsMd,
      exitOnComplete,
      reasoningLevel,
      verbose: verboseOpt,
      contextLog,
      json: jsonOpt,
    });
    return;
  }

  if (onboardingStart === "meet") process.env[MMA_ENV.START_MEET] = "1";
  if (onboardingStart === "init") process.env[MMA_ENV.START_INIT] = "1";
  const mmaDir = globalMmaDir();
  const legacyConfigPath = join(mmaDir, "config.json");
  let hasAnyConfig = existsSync(legacyConfigPath);
  if (!hasAnyConfig) {
    try {
      const { hasDomainFiles } = await import("../config/domains");
      hasAnyConfig = hasDomainFiles(mmaDir);
    } catch (err) {
      const { reportConfigDegraded } = await import("../config/degraded");
      reportConfigDegraded(
        "config.manifest_probe",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const projectConfigPath = projectDir ? join(projectDir, ".mmrc") : join(process.cwd(), ".mmrc");

  if (!hasAnyConfig && !exitOnComplete && readEnv("POST_SETUP") !== "1") {
    getDefaultChannel().writeLine(`\n  ${t("cli.first_run")}\n`);
    const { runSetup } = await import("./setup");
    const answers = await runSetup();
    const { loadConfig } = await import("../config/config");
    const { saveConfig } = await import("../config/config");
    const { applyAnswersToConfig } = await import("./setup-order");
    const { relaunchCli } = await import("./relaunch");
    const { config } = loadConfig({ configDir: mmaDir, projectConfigPath });
    applyReasoningCliOverride(config, reasoningLevel);
    applyAnswersToConfig(config, answers);
    saveConfig(config, legacyConfigPath, dirname(legacyConfigPath));
    getDefaultChannel().writeLine(pc.dim(`  ${t("cli.setup_saved_restart")}`));
    relaunchCli();
  }

  const { bootstrap } = await import("../core/bootstrap");
  const {
    agent,
    config,
    sessionManager,
    skillsModule,
    pluginManager,
    execModule,
    configDir,
    baseDir,
    logger,
    envReport,
    contextProbe,
  } = await bootstrap(undefined, projectDir, noAgentsMd, exitOnComplete, reasoningLevel, contextLog);
  if (verboseOpt) config.ui.verbosity = "verbose";
  applyLogVisibility(verboseOpt || config.ui.verbose || config.ui.verbosity === "verbose");

  const { Repl } = await import("./repl");
  const repl = new Repl(
    agent,
    config,
    sessionManager,
    skillsModule,
    pluginManager,
    configDir,
    baseDir,
    noAgentsMd,
    logger,
    true,
    envReport,
    join(configDir, "repl-history"),
    execModule,
    contextProbe,
  );

  const { startAutoUpdate } = await import("./auto-update");
  startAutoUpdate(config, logger);
  await repl.start();
}

main().catch(async (err) => {
  try {
    const { isJsonMode } = await import("./main-oneshot");
    if (isJsonMode()) {
      const { writeMachineJson } = await import("../output");
      const { buildJsonError } = await import("./json-payload");
      const { errMsg } = await import("../utils");
      writeMachineJson(buildJsonError(errMsg(err)));
    } else {
      const { getDefaultChannel } = await import("../output");
      const { cliErrorText } = await import("./error-text");
      const { pc } = await import("../ui/colors");
      getDefaultChannel().writeLine(
        pc.red(`  ${cliErrorText(err, process.argv.includes("--verbose"))}`),
        "stderr",
      );
    }
  } catch {
    // Last-resort через crash-handler (в allowlist гейта): output-слой мёртв.
    const m = await import("../core/crash-handler").catch(() => undefined);
    m?.reportFatalFallback(err);
  }
  process.exit(1);
});

/** Точка входа CLI (диспатч веток + топ-уровневый catch для `--json`). */
export { main };
