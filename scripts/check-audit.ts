// Supply-chain audit gate for `bun audit --json`. High/critical advisories
// block unless security/audit-allowlist.json has an entry with a reason and an
// unexpired date. Moderate/low advisories are reported but never block.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Advisory = { severity: string; title: string; url: string };
export type AllowEntry = { package: string; reason: string; expires: string };
export type AuditVerdict = {
  blocking: Array<{ package: string; advisory: Advisory; cause: string }>;
  ignored: Array<{ package: string; advisory: Advisory; reason: string }>;
  stale: string[];
  informational: { moderate: number; low: number };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function advisoryId(advisory: Advisory): string {
  return advisory.url.split("/").filter(Boolean).pop() ?? advisory.title;
}

function toAdvisory(value: unknown): Advisory | null {
  if (!isRecord(value)) return null;
  const { severity, title, url } = value;
  if (typeof severity !== "string" || typeof title !== "string" || typeof url !== "string") {
    return null;
  }
  return { severity, title, url };
}

function toEntry(value: unknown): AllowEntry | null {
  if (!isRecord(value)) return null;
  const { package: name, reason, expires } = value;
  if (typeof name !== "string" || typeof reason !== "string" || typeof expires !== "string") {
    return null;
  }
  return { package: name, reason, expires };
}

export function evaluateAudit(audit: unknown, allowlist: unknown, now: Date): AuditVerdict {
  const verdict: AuditVerdict = {
    blocking: [],
    ignored: [],
    stale: [],
    informational: { moderate: 0, low: 0 },
  };
  if (!isRecord(audit)) return verdict;
  const allowed = isRecord(allowlist) ? allowlist : {};
  const seen = new Set<string>();

  for (const [name, values] of Object.entries(audit)) {
    if (!Array.isArray(values)) continue;
    for (const raw of values) {
      const advisory = toAdvisory(raw);
      if (advisory === null) continue;
      const isBlocking = advisory.severity === "high" || advisory.severity === "critical";
      if (!isBlocking) {
        if (advisory.severity === "moderate") verdict.informational.moderate += 1;
        if (advisory.severity === "low") verdict.informational.low += 1;
        continue;
      }
      const id = advisoryId(advisory);
      seen.add(id);
      const entry = toEntry(allowed[id]);
      if (entry === null || entry.reason.trim() === "") {
        verdict.blocking.push({ package: name, advisory, cause: "not-allowed" });
      } else if (!Number.isFinite(Date.parse(entry.expires)) || Date.parse(entry.expires) < now.getTime()) {
        verdict.blocking.push({ package: name, advisory, cause: "expired" });
      } else {
        verdict.ignored.push({ package: name, advisory, reason: entry.reason });
      }
    }
  }
  for (const id of Object.keys(allowed)) {
    if (!seen.has(id)) verdict.stale.push(id);
  }
  return verdict;
}

export function formatAuditVerdict(verdict: AuditVerdict): string {
  const lines: string[] = [];
  if (verdict.blocking.length > 0) {
    lines.push(`audit: ${verdict.blocking.length} blocking advisories`);
    for (const { package: name, advisory, cause } of verdict.blocking) {
      lines.push(`  ${advisory.severity} ${name} ${advisoryId(advisory)} — ${cause}`);
    }
  } else {
    lines.push("audit: no blocking advisories");
  }
  if (verdict.ignored.length > 0) {
    lines.push(`audit: ${verdict.ignored.length} allowed advisories (security/audit-allowlist.json)`);
  }
  lines.push(
    `audit: ${verdict.informational.moderate} moderate, ${verdict.informational.low} low (informational)`,
  );
  if (verdict.stale.length > 0) lines.push(`audit: stale allowlist entries: ${verdict.stale.join(", ")}`);
  return lines.join("\n");
}

if (import.meta.main) {
  const auditPath = process.argv[2] ?? "audit.json";
  const allowlistPath = process.argv[3] ?? join("security", "audit-allowlist.json");
  const audit = JSON.parse(readFileSync(auditPath, "utf8")) as unknown;
  const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")) as unknown;
  const verdict = evaluateAudit(audit, allowlist, new Date());
  process.stdout.write(`${formatAuditVerdict(verdict)}\n`);
  if (verdict.blocking.length > 0) process.exit(1);
}
