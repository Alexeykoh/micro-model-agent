/**
 * Правила PII Active Directory: SID, distinguishedName (DN), UPN без TLD,
 * down-level logon `DOMAIN\user` и помеченный GUID.
 *
 * Имена AD-атрибутов (`sAMAccountName`, `userPrincipalName`, `objectGUID`,
 * `memberOf`, `ms-Mcs-AdmPwd` …) закрывает field-aware слой (`field-rules.ts`),
 * а здесь — самостоятельные значения:
 * - SID (`S-1-5-21-…-1001`) — цифровая структура;
 * - DN (`CN=…,OU=…,DC=…`) — только от двух RDN;
 * - UPN без точки (`jdoe@corp`) — обычный e-mail с TLD ловит `rf.ts`;
 * - `CORP\jdoe` — NETBIOS-домен + логин; пути/модули (`src\file.ts`,
 *   `foo\bar`) отсекаются по каталогу, расширению и форме домена;
 * - GUID — только после метки `objectGUID`/`GUID` (свободный UUID — не PII).
 */
import type { Finding } from "../../types";
import { overlapsAny, type Range } from "../../normalize";
import { runRules, type PiiRule } from "./util";

/** SID: S-1-<authority>-<subauthority>…; каждый компонент — 32-битное число. */
const SID_RE = /(?<![A-Za-z0-9-])S-1-\d{1,10}(?:-\d{1,10}){1,14}(?![A-Za-z0-9-])/gi;

function sidValid(raw: string): boolean {
  const parts = raw.slice(2).split("-").map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff)) {
    return false;
  }
  return true;
}

const DN_ATTR = "(?:CN|OU|DC|O|L|ST|C|UID)";
const DN_RDN = `${DN_ATTR}=(?:\\\\,|[^,=\\n]){1,64}`;

/** Каталоги/модули, которые не могут быть NETBIOS-доменом. */
const PATH_DOMAINS = new Set([
  "src",
  "lib",
  "app",
  "apps",
  "tests",
  "test",
  "docs",
  "doc",
  "dist",
  "build",
  "bin",
  "obj",
  "out",
  "tmp",
  "temp",
  "var",
  "etc",
  "usr",
  "home",
  "users",
  "windows",
  "program",
  "files",
  "data",
  "node_modules",
  "packages",
  "scripts",
  "config",
  "assets",
  "public",
  "vendor",
]);

const FILE_EXT =
  /\.(?:tsx?|jsx?|mjs|cjs|json|md|py|go|rs|java|class|txt|ya?ml|toml|lock|html?|css|scss|sql|sh|ps1|bat|cmd|env|log|cs|vb|cpp|hpp|xml|zip|png|jpe?g|gif|pdf|svg|ico|exe|dll|config)$/i;

function accountValid(raw: string): boolean {
  const i = raw.indexOf("\\");
  if (i < 0) return false;
  const domain = raw.slice(0, i);
  const user = raw.slice(i + 1);
  if (domain.length < 2 || user.length < 2) return false;
  if (PATH_DOMAINS.has(domain.toLowerCase())) return false;
  if (FILE_EXT.test(user) || user === "." || user === "..") return false;
  // NETBIOS в логах обычно в верхнем регистре; FQDN/составной — с точкой,
  // дефисом, подчёркиванием или цифрой. `foo\bar` слишком похоже на путь/код.
  return /[A-Z]/.test(domain) || domain.includes(".") || /[-_\d]/.test(domain);
}

const AD_RULES: readonly PiiRule[] = [
  {
    kind: "ad-sid",
    re: SID_RE,
    confidence: 0.9,
    validate: sidValid,
  },
  {
    kind: "ad-dn",
    re: new RegExp(`(?<![\\w-])${DN_RDN}(?:,${DN_RDN})+(?![\\w-])`, "gi"),
    confidence: 0.85,
  },
  {
    kind: "ad-upn",
    re: /(?<![\w.+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{1,62}(?![\w.-])/g,
    confidence: 0.8,
  },
  {
    kind: "ad-account",
    re: /(?<![\w\\/])[A-Za-z][A-Za-z0-9.-]{0,62}\\[A-Za-z0-9._$-]{1,64}(?![\w\\/])/g,
    confidence: 0.75,
    validate: accountValid,
  },
];

const GUID_LABELED_RE =
  /\b(?:object_?guid|guid)\s*[:=]\s*["']?\{?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?/gi;

/** GUID только после явной метки: маскируется значение, метка остаётся. */
function detectLabeledGuid(text: string, excluded: readonly Range[]): Finding[] {
  const out: Finding[] = [];
  const re = new RegExp(GUID_LABELED_RE.source, `${GUID_LABELED_RE.flags}d`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const span = m.indices?.[1];
    if (!span || overlapsAny(span[0], span[1], excluded)) continue;
    out.push({
      dataClass: "pii",
      kind: "ad-guid",
      start: span[0],
      end: span[1],
      confidence: 0.9,
      redact: true,
    });
  }
  return out;
}

/** Находки PII Active Directory. */
export function detectAdPii(text: string, excluded: readonly Range[]): Finding[] {
  if (!text) return [];
  const findings = [...runRules(text, AD_RULES, excluded), ...detectLabeledGuid(text, excluded)];
  return findings.sort((a, b) => a.start - b.start);
}
