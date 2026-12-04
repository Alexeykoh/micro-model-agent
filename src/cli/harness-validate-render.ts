// Человеческий вывод `mma harness validate` (H18.4, спека §5.3).
//
// Формат проблемы — ровно `file:line — проблема — как починить`; формат
// пройденной проверки — `ok  <id>  <короткий итог>`. Тексты — через `t()`.
import { pc } from "../ui/colors";
import type { HarnessCheck, HarnessValidateReport } from "../modules/harness";

type Translate = (key: string, params?: Record<string, string | number>) => string;

function statusPrefix(status: HarnessCheck["status"]): string {
  if (status === "pass") return pc.green("ok  ");
  if (status === "warn") return pc.yellow("warn");
  return pc.red("fail");
}

function detail(check: HarnessCheck, t: Translate): string {
  if (check.detailKey === undefined) return check.detail ?? "";
  return t(check.detailKey, check.params);
}

/** Сколько проблем одной проверки печатать в human-режиме (JSON не режется). */
const MAX_ISSUES_PER_CHECK = 8;

function issueLine(
  issue: NonNullable<HarnessCheck["issues"]>[number],
  t: Translate,
): string {
  const where = issue.line !== undefined ? `${issue.file}:${issue.line}` : issue.file;
  return `      ${where} — ${t(issue.messageKey, issue.params)} — ${t(issue.fixKey, issue.params)}`;
}

/** Строки `mma harness validate` (§5.3). */
export function renderHarnessValidate(report: HarnessValidateReport, t: Translate): string[] {
  const lines = [pc.dim(t("cli.harness.validate.header"))];
  for (const check of report.checks) {
    lines.push(`${statusPrefix(check.status)}  ${check.id.padEnd(20)} ${detail(check, t)}`);
    const issues = check.issues ?? [];
    for (const issue of issues.slice(0, MAX_ISSUES_PER_CHECK)) lines.push(issueLine(issue, t));
    if (issues.length > MAX_ISSUES_PER_CHECK) {
      lines.push(`      ${t("cli.harness.validate.more_issues", { count: issues.length - MAX_ISSUES_PER_CHECK })}`);
    }
  }
  const { pass, warn, fail } = report.summary;
  const summary = report.ok
    ? warn > 0
      ? t("cli.harness.validate.result_warn", { pass, warn, fail })
      : t("cli.harness.validate.result_ok", { pass, warn, fail })
    : t("cli.harness.validate.result_fail", { pass, warn, fail });
  lines.push((report.ok ? pc.green(summary) : pc.red(summary)) as string);
  return lines;
}
