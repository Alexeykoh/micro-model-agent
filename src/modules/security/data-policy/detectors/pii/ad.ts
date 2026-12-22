/**
 * Правила PII Active Directory: SID и distinguishedName (DN).
 *
 * Имена AD-атрибутов (`sAMAccountName`, `userPrincipalName`, `objectGUID`,
 * `memberOf`, `ms-Mcs-AdmPwd` …) закрывает field-aware слой (`field-rules.ts`),
 * а здесь — самостоятельные значения, которые узнаются без имени поля:
 * - SID (`S-1-5-21-…-1001`) — высокая точность, цифровая структура;
 * - DN (`CN=…,OU=…,DC=…`) — только от двух RDN с известными атрибутами,
 *   одиночное `CN=foo` не PII.
 */
import type { Finding } from "../../types";
import type { Range } from "../../normalize";
import { runRules, type PiiRule } from "./util";

/** SID: S-1-<authority>-<subauthority>…; каждый компонент — 32-битное число. */
const SID_RE = /(?<![A-Za-z0-9-])S-1-\d{1,10}(?:-\d{1,10}){1,14}(?![A-Za-z0-9-])/g;

function sidValid(raw: string): boolean {
  const parts = raw.slice(2).split("-").map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff)) {
    return false;
  }
  return true;
}

const DN_ATTR = "(?:CN|OU|DC|O|L|ST|C|UID)";
const DN_RDN = `${DN_ATTR}=[^,=\\n]{1,64}`;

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
];

/** Находки PII Active Directory. */
export function detectAdPii(text: string, excluded: readonly Range[]): Finding[] {
  if (!text) return [];
  return runRules(text, AD_RULES, excluded);
}
