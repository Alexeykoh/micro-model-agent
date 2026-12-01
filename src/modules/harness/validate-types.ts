// Общие типы и хелперы структурной проверки харнесса (H18.4).
//
// Здесь нет проверок: только контракт отчёта (§5.4), входные формы источников
// и сборка проверки. Сканеры (секреты/ссылки) — в `validate-scan.ts`.
export const HARNESS_VALIDATE_SCHEMA = "mma.harnessValidate/1";

export type HarnessCheckStatus = "pass" | "warn" | "fail";
export type HarnessCheckSeverity = "error" | "warn";
export type HarnessTextParams = Record<string, string | number>;

/** Конкретная проблема с адресом `file:line` (human §5.3, JSON §5.4). */
export interface HarnessIssue {
  file: string;
  line?: number;
  /** Английский стабильный текст (JSON); human локализует через `messageKey`. */
  message: string;
  fix: string;
  messageKey: string;
  fixKey: string;
  params?: HarnessTextParams;
}

export interface HarnessCheck {
  id: string;
  severity: HarnessCheckSeverity;
  status: HarnessCheckStatus;
  detail?: string;
  detailKey?: string;
  params?: HarnessTextParams;
  issues?: HarnessIssue[];
}

/** Плоская проблема: ровно поля `file`/`rule`/`message`/`fix` из задачи. */
export interface HarnessProblem {
  file: string;
  line?: number;
  rule: string;
  message: string;
  fix: string;
}

export interface HarnessValidateReport {
  schema: typeof HARNESS_VALIDATE_SCHEMA;
  ok: boolean;
  checks: HarnessCheck[];
  problems: HarnessProblem[];
  summary: { pass: number; warn: number; fail: number };
}

export interface ValidateToolInput {
  name: string;
  description?: string;
  parameters?: unknown;
}

export interface ValidateSkillInput {
  name: string;
  /** Имя каталога скилла (dir-style) либо имя файла без `.md`. */
  dirName?: string;
  sourcePath: string;
  description: string;
  keywords: readonly string[];
  /** Размер тела в символах. */
  chars: number;
  /** Тело в токенах; без него считается из `content`. */
  tokens?: number;
  content?: string;
  /** Источник загрузки (`builtin`/`global`/`project`) — для дублей. */
  kind?: string;
}

export interface ValidateAgentsMdInput {
  path: string;
  content: string;
}

export interface ValidateMemoryInput {
  name: string;
  /** Отображаемый путь файла (для `file:line`). */
  path?: string;
  chars: number;
  readable: boolean;
  cause?: string;
  content?: string;
}

export interface ValidateConfigKeyInput {
  key: string;
  value: unknown;
  /** Обязательный ключ: пустое значение — ошибка, а не предупреждение. */
  required?: boolean;
}

export interface ValidateSystemInput {
  text: string;
  tokenCount: number;
  budget: number;
  excluded?: readonly string[];
  blocks?: ReadonlyArray<{
    label: string;
    tokens: number;
    included: boolean;
    priority?: string;
    essential?: boolean;
  }>;
}

export interface HarnessValidateInput {
  system?: ValidateSystemInput;
  tools?: readonly ValidateToolInput[];
  skills?: {
    health?: { status: "ok" | "degraded" | "failed"; reason?: string };
    items: readonly ValidateSkillInput[];
    /** Бюджет одного скилла в токенах; дефолт — SKILLS_LOADED_TOKENS_CAP. */
    budgetTokens?: number;
  };
  agentsMd?: { files: readonly ValidateAgentsMdInput[]; disabled?: boolean };
  memory?: readonly ValidateMemoryInput[];
  config?: {
    provider?: string;
    model?: string;
    keys: readonly ValidateConfigKeyInput[];
  };
  /** Корень проекта для ссылок, записанных относительно него. */
  baseDir?: string;
}

export interface HarnessValidateDeps {
  /** Проверка существования пути; тесты подменяют без FS. */
  fileExists?: (path: string) => boolean;
}

export const REQUIRED_CONFIG_KEYS: ReadonlySet<string> = new Set(["model", "provider.active", "contextWindow"]);

/** Секреты и markdown-ссылки сканирует `validate-scan.ts`. */

export function issue(
  file: string,
  line: number | undefined,
  en: string,
  enFix: string,
  messageKey: string,
  fixKey: string,
  params?: HarnessTextParams,
): HarnessIssue {
  return {
    file,
    ...(line !== undefined ? { line } : {}),
    message: en,
    fix: enFix,
    messageKey,
    fixKey,
    ...(params !== undefined ? { params } : {}),
  };
}

/** Проверка без нарушений — pass; иначе статус диктует severity. */
export function check(
  id: string,
  severity: HarnessCheckSeverity,
  issues: HarnessIssue[],
  detail: string,
  detailKey: string,
  params?: HarnessTextParams,
): HarnessCheck {
  const status: HarnessCheckStatus =
    issues.length === 0 ? "pass" : severity === "error" ? "fail" : "warn";
  return {
    id,
    severity,
    status,
    detail,
    detailKey,
    ...(params !== undefined ? { params } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  };
}

/** Нет источника проверки — честный warn, а не выдуманный pass. */
export function unavailable(
  id: string,
  severity: HarnessCheckSeverity,
  detail: string,
  detailKey: string,
): HarnessCheck {
  return { id, severity, status: "warn", detail, detailKey };
}
