/**
 * Response-side DLP: ответ провайдера перед возвратом в контекст/UI.
 * Маски необратимые (без token id): секреты/классы из `responseClasses`,
 * exact-match термины и скрытые provider-glob пути.
 */
import type { ProjectPolicy, TextProjection } from "./project";
import { projectText } from "./project";
import type { DataClass, DataPolicyConfig, EgressTarget } from "./types";

const VALID_CLASSES: ReadonlySet<string> = new Set(["path", "machine", "env", "secret", "pii", "file-content"]);

function emptyProjection(text: string): TextProjection {
  return { text, changed: false, audited: false, stats: {}, findings: [], tokens: [], redactions: [] };
}

function mergeProjection(acc: TextProjection, next: TextProjection): TextProjection {
  if (!next.changed && !next.audited) return acc;
  const stats = { ...acc.stats };
  for (const [k, n] of Object.entries(next.stats)) {
    stats[k as DataClass] = (stats[k as DataClass] ?? 0) + (n ?? 0);
  }
  return {
    text: next.text,
    changed: acc.changed || next.changed,
    audited: acc.audited || next.audited,
    stats,
    findings: [...acc.findings, ...next.findings],
    tokens: [...acc.tokens, ...next.tokens],
    redactions: [...acc.redactions, ...next.redactions],
  };
}

/** Сконфигурировать политику response-прохода: untrusted-цель и только нужные классы. */
function responsePolicy(policy: ProjectPolicy, egress: Partial<DataPolicyConfig["egress"]>): ProjectPolicy {
  const config = policy.config;
  const target: EgressTarget = { kind: "provider", trusted: false, host: policy.target.host };
  return {
    ...policy,
    target,
    config: {
      ...config,
      pseudonymize: false,
      egress: {
        paths: false,
        machine: false,
        env: false,
        pii: false,
        fileContent: false,
        secrets: config.egress.secrets !== false,
        ...egress,
      },
    },
  };
}

/**
 * Спроецировать ответ провайдера. `policy.target` не влияет на доверие:
 * response-scan настроен явно списком классов.
 */
export function projectResponseText(text: string, policy: ProjectPolicy): TextProjection {
  const config = policy.config;
  if (!config.enabled || !config.responseScan || !text) return emptyProjection(text);
  const classes = new Set<DataClass>();
  for (const cls of config.responseClasses ?? ["secret"]) {
    if (VALID_CLASSES.has(cls)) classes.add(cls);
  }
  let out = emptyProjection(text);
  if (classes.has("secret") || classes.has("pii") || classes.has("path") || classes.has("machine") || classes.has("env") || classes.has("file-content")) {
    const pass = projectText(
      out.text,
      responsePolicy(policy, {
        secrets: classes.has("secret") && config.egress.secrets !== false,
        pii: classes.has("pii"),
        paths: classes.has("path"),
        machine: classes.has("machine") || classes.has("env"),
        env: classes.has("env"),
        fileContent: classes.has("file-content"),
      }),
      undefined,
      { classFilter: classes, forceMask: true },
    );
    out = mergeProjection(out, pass);
  }
  if ((config.sensitiveTerms ?? []).length > 0) {
    const pass = projectText(
      out.text,
      responsePolicy(policy, { pii: true, secrets: false }),
      undefined,
      { classFilter: new Set<DataClass>(["pii"]), forceMask: true, onlyKinds: new Set(["term"]) },
    );
    out = mergeProjection(out, pass);
  }
  const hasHiddenGlobs = (config.providerBlockGlobs ?? []).length > 0 || (config.apiHiddenGlobs ?? []).length > 0;
  if (hasHiddenGlobs) {
    const pass = projectText(
      out.text,
      responsePolicy(policy, { paths: true, secrets: false }),
      undefined,
      {
        classFilter: new Set<DataClass>(["path"]),
        forceMask: true,
        onlyHiddenPaths: true,
      },
    );
    out = mergeProjection(out, pass);
  }
  return out;
}
