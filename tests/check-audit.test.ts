// Supply-chain audit gate: high/critical advisories block only when they are
// not covered by an allowlist entry with a reason and a non-expired date.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateAudit, formatAuditVerdict } from "../scripts/check-audit";

const NOW = new Date("2026-11-28T00:00:00Z");
const tempDirs: string[] = [];

function advisory(severity: string, id: string) {
  return {
    severity,
    title: `fixture ${id}`,
    url: `https://github.com/advisories/${id}`,
  };
}

function allowlist(id: string, expires: string, reason = "dev-only") {
  return { [id]: { package: "happy-dom", reason, expires } };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-audit", () => {
  it("blocks a high advisory with no allowlist entry", () => {
    const verdict = evaluateAudit({ "happy-dom": [advisory("high", "GHSA-1111-2222-3333")] }, {}, NOW);
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0]?.cause).toBe("not-allowed");
  });

  it("does not block a high advisory covered by a valid allowlist entry", () => {
    const id = "GHSA-1111-2222-3333";
    const verdict = evaluateAudit(
      { "happy-dom": [advisory("high", id)] },
      allowlist(id, "2026-12-31"),
      NOW,
    );
    expect(verdict.blocking).toEqual([]);
    expect(verdict.ignored).toHaveLength(1);
    expect(verdict.ignored[0]?.reason).toBe("dev-only");
  });

  it("blocks an expired allowlist entry", () => {
    const id = "GHSA-1111-2222-3333";
    const verdict = evaluateAudit(
      { "happy-dom": [advisory("high", id)] },
      allowlist(id, "2026-11-01"),
      NOW,
    );
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0]?.cause).toBe("expired");
  });

  it("never blocks moderate or low advisories", () => {
    const verdict = evaluateAudit(
      { vitest: [advisory("moderate", "GHSA-aaaa-bbbb-cccc"), advisory("low", "GHSA-dddd-eeee-ffff")] },
      {},
      NOW,
    );
    expect(verdict.blocking).toEqual([]);
    expect(verdict.informational).toEqual({ moderate: 1, low: 1 });
  });

  it("covers every current high advisory with the shipped allowlist", () => {
    const allow = JSON.parse(
      readFileSync(join(process.cwd(), "security/audit-allowlist.json"), "utf8"),
    );
    const current = {
      "happy-dom": [
        advisory("high", "GHSA-834v-8h66-3h79"),
        advisory("high", "GHSA-c8p4-j97h-3vg8"),
      ],
      nanoid: [advisory("high", "GHSA-2v37-7h3g-55p8")],
      "source-map-js": [advisory("high", "GHSA-68fv-2mgg-jv7q")],
      vite: [advisory("high", "GHSA-587h-7wmj-h5pm")],
    };
    expect(evaluateAudit(current, allow, NOW).blocking).toEqual([]);
  });

  it("exits non-zero when a high advisory is not allowlisted", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-auditcheck-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "security"));
    const auditPath = join(dir, "audit.json");
    const allowPath = join(dir, "security/audit-allowlist.json");
    writeFileSync(auditPath, JSON.stringify({ "happy-dom": [advisory("high", "GHSA-xxxx-yyyy-zzzz")] }));
    writeFileSync(allowPath, "{}");
    const res = spawnSync(
      process.execPath,
      ["run", join(process.cwd(), "scripts/check-audit.ts"), auditPath, allowPath],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(1);
    expect(res.stdout + res.stderr).toContain("GHSA-xxxx-yyyy-zzzz");
  });

  it("formats blocking advisories with id and cause", () => {
    const text = formatAuditVerdict({
      blocking: [
        {
          package: "happy-dom",
          advisory: advisory("high", "GHSA-1111-2222-3333"),
          cause: "expired",
        },
      ],
      ignored: [],
      stale: [],
      informational: { moderate: 0, low: 0 },
    });
    expect(text).toContain("GHSA-1111-2222-3333");
    expect(text).toContain("expired");
  });
});
