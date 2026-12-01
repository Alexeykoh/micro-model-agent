// Человеческий вывод `mma harness diff` (H18.3, спека §5.2).
//
// Вынесено из `harness-render.ts`, чтобы каждый файл держался ≤300 строк
// (правило 6). Построчно, без boxed-панелей; подписи — через `t()`.
import { pc } from "../ui/colors";
import type { HarnessDiff, HarnessDiffChange } from "../modules/harness";

type Translate = (key: string, params?: Record<string, string | number>) => string;

function labelLine(field: string, body: string): string {
  return `${field.padEnd(8)} ${body}`;
}

function endpointLabel(diff: HarnessDiff, side: "a" | "b", t: Translate): string {
  const endpoint = diff[side];
  if (endpoint.kind === "live") return t("cli.harness.source_live");
  return endpoint.sessionId ?? t("cli.harness.source_session");
}

function formatValue(value: unknown, t: Translate): string {
  if (value === undefined) return t("cli.harness.unknown");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function delta(before: unknown, after: unknown): string {
  if (typeof before !== "number" || typeof after !== "number") return "";
  const diff = after - before;
  return ` (${diff >= 0 ? "+" : ""}${diff})`;
}

function genericChange(change: HarnessDiffChange, t: Translate): string {
  const path = change.path.replace(/^[a-z]+\./, "");
  if (change.kind === "changed") {
    return `~ ${path}   ${formatValue(change.before, t)} → ${formatValue(change.after, t)}${delta(
      change.before,
      change.after,
    )}`;
  }
  const mark = change.kind === "added" ? "+" : "−";
  return `${mark} ${path}   ${formatValue(change.after ?? change.before, t)}`;
}

function sectionLine(
  field: string,
  changes: readonly HarnessDiffChange[],
  t: Translate,
): string {
  if (changes.length === 0) return labelLine(field, t("cli.harness.state_same"));
  const added = changes.filter((change) => change.kind === "added").length;
  const removed = changes.filter((change) => change.kind === "removed").length;
  const changed = changes.filter((change) => change.kind === "changed").length;
  return labelLine(
    field,
    t("cli.harness.diff_counts", { added, removed, changed }),
  );
}

function blockDetails(changes: readonly HarnessDiffChange[], t: Translate): string[] {
  return changes.map((change) => {
    const label = change.path.slice("blocks.".length);
    const mark = change.kind === "added" ? "+" : change.kind === "removed" ? "−" : "~";
    const beforeTokens = (change.before as { tokens?: number } | undefined)?.tokens;
    const afterTokens = (change.after as { tokens?: number } | undefined)?.tokens;
    if (change.kind === "changed") {
      return `         ${t("cli.harness.diff_block_changed", {
        label,
        before: beforeTokens ?? 0,
        after: afterTokens ?? 0,
        delta: delta(beforeTokens, afterTokens),
      })}`;
    }
    return `         ${t("cli.harness.diff_block", {
      mark,
      label,
      tokens: (change.after as { tokens?: number } | undefined)?.tokens ?? beforeTokens ?? 0,
    })}`;
  });
}

function toolDetails(
  changes: readonly HarnessDiffChange[],
  changesFor: (path: string) => HarnessDiffChange | undefined,
  t: Translate,
): string[] {
  return changes.map((change) => {
    const [, name, field] = change.path.split(".");
    if (change.kind !== "changed") {
      return `         ${t("cli.harness.diff_tool", {
        mark: change.kind === "added" ? "+" : "−",
        name: name ?? "",
      })}`;
    }
    if (field === "parametersSha256") {
      const chars = changesFor(`tools.${name ?? ""}.parametersChars`);
      return `         ${t("cli.harness.diff_tool_params", {
        name: name ?? "",
        before: formatValue(change.before, t),
        after: formatValue(change.after, t),
        delta: chars ? delta(chars.before, chars.after) : "",
      })}`;
    }
    return `         ${t("cli.harness.diff_tool_field", {
      name: name ?? "",
      field: field ?? "",
    })}`;
  });
}

/** Строки `mma harness diff` (§5.2). */
export function renderHarnessDiff(diff: HarnessDiff, t: Translate): string[] {
  const unknown = new Set(diff.unknown.map((entry) => entry.path));
  const lines = [
    pc.dim(
      t("cli.harness.diff_header", {
        label: t("cli.harness.label"),
        a: endpointLabel(diff, "a", t),
        b: endpointLabel(diff, "b", t),
      }),
    ),
  ];
  const byPrefix = (prefix: string): HarnessDiffChange[] =>
    diff.changes.filter((change) => change.path === prefix || change.path.startsWith(`${prefix}.`));

  const system = byPrefix("system");
  const systemParts: string[] = [];
  const sha = system.find((change) => change.path === "system.sha256");
  if (sha) {
    systemParts.push(
      t("cli.harness.diff_sha", {
        before: formatValue(sha.before, t),
        after: formatValue(sha.after, t),
      }),
    );
  }
  const chars = system.find((change) => change.path === "system.chars");
  if (chars) {
    systemParts.push(
      t("cli.harness.diff_chars", {
        before: formatValue(chars.before, t),
        after: formatValue(chars.after, t),
        delta: delta(chars.before, chars.after),
      }),
    );
  }
  if (systemParts.length === 0 && system.length > 0) {
    systemParts.push(...system.map((change) => genericChange(change, t)));
  }
  if (systemParts.length === 0) {
    lines.push(labelLine(t("cli.harness.field_system"), t("cli.harness.state_same")));
  } else {
    lines.push(
      labelLine(
        t("cli.harness.field_system"),
        `${t("cli.harness.state_changed")}   ${systemParts.join("   ")}`,
      ),
    );
  }

  if (!unknown.has("blocks")) {
    const changes = byPrefix("blocks");
    lines.push(sectionLine(t("cli.harness.field_blocks"), changes, t));
    lines.push(...blockDetails(changes, t));
  }
  if (!unknown.has("tools")) {
    const changes = byPrefix("tools");
    lines.push(sectionLine(t("cli.harness.field_tools"), changes, t));
    lines.push(
      ...toolDetails(
        changes,
        (path) => diff.changes.find((change) => change.path === path),
        t,
      ),
    );
  }
  if (!unknown.has("params")) {
    const changes = byPrefix("params");
    lines.push(sectionLine(t("cli.harness.field_params"), changes, t));
    lines.push(
      ...changes.map((change) => `         ${genericChange(change, t)}`),
    );
  }
  for (const [path, field] of [
    ["skills", "cli.harness.field_skills"],
    ["memory", "cli.harness.field_memory"],
    ["config", "cli.harness.field_config"],
  ] as const) {
    if (unknown.has(path)) continue;
    const changes = byPrefix(path);
    lines.push(sectionLine(t(field), changes, t));
    if (path === "config") {
      lines.push(...changes.map((change) => `         ${genericChange(change, t)}`));
    }
  }
  if (diff.unknown.length > 0) {
    lines.push(
      t("cli.harness.diff_unknown", {
        paths: diff.unknown.map((entry) => entry.path).join(", "),
      }),
    );
  }
  lines.push(t("cli.harness.diff_identical", { value: String(diff.identical) }));
  return lines;
}
