/**
 * Фаза 1 bootstrap: пути, конфиг, локаль, логгер.
 *
 * Порядок сайд-эффектов 1:1 с исходным `bootstrap()`: резолв каталога →
 * `loadConfig` → `setLocale` → CLI-override reasoning → audit-нотифаер →
 * создание `Logger` (+ отложенное логирование ошибки нотифаера) → синк
 * бандл-манифеста сертификаций (best-effort, молча).
 */
import { join } from "path";
import { loadConfig } from "../../config/config";
import { DEFAULTS } from "../../config/defaults";
import { Logger } from "../../logger/app-logger";
import { setLocale, setMissingKeyReporter } from "../../i18n/index";
import { globalMmaDir } from "../../config/paths";
import type { AppConfig, ReasoningLevel } from "../../config/types";
import { errMsg } from "../../utils";
import { normalizeLogLevel } from "./state";
import { applyConfigProfileAtBoot } from "../../modules/build/profile";
import { buildAppliedEntry, buildEventLayers, emitBuildEvent } from "../../modules/build/events";

/**
 * CLI --reasoning переопределяет конфигурационный режим
 * (приоритет: CLI > config > default). "auto" пропускается — полагаемся
 * на конфиг. Строка CLI приводится к типизированному ReasoningLevel.
 */
export function applyReasoningCliOverride(
  config: AppConfig,
  reasoningLevel: string | undefined,
): void {
  if (!reasoningLevel || reasoningLevel === "auto") return;
  if (!config.reasoning) {
    // Секция строится из DEFAULTS, а не из литералов: ручная копия молча
    // расходилась с дефолтом (`overrideCooldown: 3` против 5) и теряла
    // `baseline`/будущие поля (W8, единый источник правды).
    config.reasoning = { ...DEFAULTS.reasoning!, mode: reasoningLevel as ReasoningLevel };
  } else {
    config.reasoning.mode = reasoningLevel as ReasoningLevel;
  }
}

/** Итог фазы конфига: каталог, конфиг, флаг легаси, готовый логгер. */
export interface ConfigPhase {
  /** Каталог конфига (резолвнутый). */
  dir: string;
  /** Путь проектного `.mmrc` (для `loadConfig`). */
  projectConfigPath: string;
  /** Загруженный конфиг (мутабельный, живой на всю сессию). */
  config: AppConfig;
  /** true при легаси config.json (доменных файлов нет). */
  legacyDetected: boolean;
  /** Явно заданные ключи из всех слоёв конфига и env (до слияния с дефолтами). */
  explicitKeys: ReadonlySet<string>;
  /** Настроенный логгер (logDir + i18n-репортер уже подключены). */
  logger: Logger;
}

/**
 * Швы фазы конфига для тестов: отказ egress-обвязки и манифеста воспроизводим
 * без реальных динамических импортов (иначе чек остаётся непроверяемым).
 */
export interface ConfigPhaseDeps {
  /** Настройка audit-нотифаера + DLP-guard для webhook. */
  wireAuditEgress?: (config: AppConfig, projectDir: string | undefined) => Promise<void>;
  /** Синк бандл-манифеста сертификаций в `~/.mma/certifications.json`. */
  syncManifest?: () => { synced: boolean };
}

/**
 * Egress-обвязка конфига упала: не блокируем старт, но оставляем различимый
 * сигнал в `app.jsonl` (INV-15) — молчаливый отказ выглядит как «всё хорошо».
 */
export function reportEgressDegraded(
  logger: Pick<Logger, "logSilent">,
  source: "module:security" | "module:certification",
  operation: string,
  cause: string,
): void {
  logger.logSilent("warn", `egress degraded: ${operation} — ${cause}`, {
    signal: "egress_degraded",
    source,
    operation,
    kind: "degraded",
    cause,
    recoverable: true,
  });
}

/** Боевая egress-обвязка: нотифаер + guard по конфигу. */
async function defaultWireAuditEgress(config: AppConfig, projectDir: string | undefined): Promise<void> {
  const { globalAuditNotifier, setAuditEgressGuard } = await import(
    "../../modules/security/audit-notifier"
  );
  if (config.security?.auditNotifier) {
    globalAuditNotifier.updateConfig({
      ...(config.security.auditNotifier as Partial<typeof config.security.auditNotifier>),
      // Политика исходящих вызовов каркаса (W13): адресат webhook-нотификации
      // проверяется по сетевой политике, а не «как получилось».
      ...(config.security.network ? { networkConfig: config.security.network } : {}),
    });
  }
  // E2: webhook-нотификации — внешний egress, payload проходит ту же DLP.
  const { apiGuard } = await import("../../runtime/egress");
  setAuditEgressGuard(apiGuard({ config, workspace: projectDir }));
}

/**
 * Грузит конфиг и готовит логгер.
 * @param configDir каталог конфига (опционально); @param projectDir workspace (опционально);
 * @param reasoningLevel CLI-override reasoning (опционально).
 * @returns каталог, конфиг, флаг легаси, явные ключи и логгер.
 */
export async function initConfigPhase(
  configDir?: string,
  projectDir?: string,
  reasoningLevel?: string,
  deps: ConfigPhaseDeps = {},
): Promise<ConfigPhase> {
  const dir = configDir || globalMmaDir();
  const projectConfigPath = projectDir ? join(projectDir, ".mmrc") : join(process.cwd(), ".mmrc");

  const { config, legacyDetected, explicitKeys } = loadConfig({ configDir: dir, projectConfigPath });
  // Слои config profile — до того, как модули/контекст прочитали конфиг (H02
  // §5.3/§5.4). Живых эффектов на boot нет; без файлов профиля дерево прежнее.
  const profile = applyConfigProfileAtBoot(config, {
    configDir: dir,
    projectDir: projectDir ?? process.cwd(),
  });
  setLocale(config.locale);

  // CLI --reasoning перебивает режим конфига (приоритет: CLI > config > default)
  applyReasoningCliOverride(config, reasoningLevel);

  // Глобальный audit-нотифаер — по конфигу
  let auditNotifyError: string | undefined;
  try {
    await (deps.wireAuditEgress ?? defaultWireAuditEgress)(config, projectDir);
  } catch (err) {
    // Logger ещё не создан — запомним и залогируем после его инициализации.
    auditNotifyError = errMsg(err);
  }

  const logger = new Logger(normalizeLogLevel(config.logLevel));
  logger.setLogDir(join(dir, "logs"));
  // Диагностика опечаток в ключах i18n — видна только на debug-уровне.
  setMissingKeyReporter((key) => logger.debug(`Missing i18n key: ${key}`));
  if (auditNotifyError) {
    reportEgressDegraded(logger, "module:security", "egress.audit_notifier", auditNotifyError);
  }
  // Событие сборки на boot (BC3): сессии ещё нет, сигнал не теряется — app.jsonl.
  if (profile.applied && profile.revision) {
    emitBuildEvent(
      buildAppliedEntry({
        edition: profile.edition ?? "config-profile",
        revision: profile.revision,
        previous: null,
        layers: buildEventLayers(profile.layers),
      }),
      { app: logger },
    );
  }
  logger.debug("MMA bootstrap", {
    version: config.version,
    model: config.model,
    ...(profile.applied ? { profileRevision: profile.revision } : {}),
  });

  // Синхронизируем бандл-манифест версии пакета в ~/.mma/certifications.json
  // (бандл-записи затирают свои ключи при апдейте; пользовательские сохраняются).
  // Best-effort: старт не блокируем, отказ — сигналом в app.jsonl.
  try {
    let syncResult: { synced: boolean };
    if (deps.syncManifest) {
      syncResult = deps.syncManifest();
    } else {
      // Динамический импорт остаётся ленивым: модуль сертификации грузится
      // только при старте, а не в тестах чистой фазы конфига.
      const { syncGlobalManifest } = await import("../../modules/certification/manifest");
      syncResult = syncGlobalManifest();
    }
    if (syncResult.synced) {
      logger.debug("Certification manifest synced from package");
    }
  } catch (err) {
    // Метки сертификации косметические — старт не блокируем никогда.
    reportEgressDegraded(logger, "module:certification", "egress.cert_manifest", errMsg(err));
  }

  return { dir, projectConfigPath, config, legacyDetected, explicitKeys, logger };
}
