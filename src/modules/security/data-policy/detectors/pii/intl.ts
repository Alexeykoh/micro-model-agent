/**
 * Международные и сетевые PII-формы с высокой точностью.
 *
 * - US SSN: `AAA-GG-SSSS` с проверкой действительности area/group/serial;
 * - IPv4: только валидные октеты, без `0/8`, loopback `127/8`, multicast `>=224`;
 * - MAC-адрес: 6 байт hex, исключая `00:…` и `ff:…`;
 * - крипто-кошельки: ETH `0x…` (40 hex), BTC bech32 (`bc1`/`tb1`),
 *   BTC legacy Base58 с проверкой контрольной суммы (double-SHA256).
 */
import { createHash } from "node:crypto";
import type { Finding } from "../../types";
import type { Range } from "../../normalize";
import { runRules, type PiiRule } from "./util";

const SSN_RE = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;

function ssnValid(raw: string): boolean {
  const [area, group, serial] = raw.split("-");
  const a = Number(area);
  if (a === 0 || a === 666 || a >= 900) return false;
  if (group === "00" || serial === "0000") return false;
  return true;
}

const IPV4_RE = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;

function ipv4Valid(raw: string): boolean {
  const parts = raw.split(".");
  if (parts.length !== 4) return false;
  if (parts.some((p) => p.length > 1 && p.startsWith("0"))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a] = nums;
  // 0/8 — unspecified/this-network, 127/8 — loopback, >=224 — multicast/reserved.
  if (a === 0 || a === 127 || a >= 224) return false;
  return true;
}

const MAC_RE = /(?<![0-9A-Fa-f:])(?:(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}|(?:[0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2})(?![0-9A-Fa-f:])/g;

function macValid(raw: string): boolean {
  const hex = raw.replace(/[:-]/g, "").toLowerCase();
  return hex !== "000000000000" && hex !== "ffffffffffff";
}

const ETH_RE = /(?<![\w])0x[0-9a-fA-F]{40}(?![\w])/g;

const BTC_BECH32_RE = /(?<![\w])(?:bc1|tb1)[ac-hj-np-z02-9]{11,71}(?![\w])/gi;

function bech32Valid(raw: string): boolean {
  // Bech32 не допускает смешение регистров.
  return !(/[a-z]/.test(raw) && /[A-Z]/.test(raw));
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BTC_LEGACY_RE = /(?<![\w])[13][1-9A-HJ-NP-Za-km-z]{25,34}(?![\w])/g;

function base58CheckValid(raw: string): boolean {
  let num = 0n;
  for (const ch of raw) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx < 0) return false;
    num = num * 58n + BigInt(idx);
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.unshift(Number(num & 0xffn));
    num >>= 8n;
  }
  for (let i = 0; i < raw.length && raw[i] === "1"; i++) bytes.unshift(0);
  // P2PKH/P2SH: 1 байт версии + 20 байт хэша + 4 байта контрольной суммы.
  if (bytes.length !== 25) return false;
  const payload = Buffer.from(bytes.slice(0, 21));
  const digest = createHash("sha256")
    .update(createHash("sha256").update(payload).digest())
    .digest();
  return digest.subarray(0, 4).equals(Buffer.from(bytes.slice(21)));
}

const INTL_RULES: readonly PiiRule[] = [
  {
    kind: "us-ssn",
    re: SSN_RE,
    confidence: 0.85,
    validate: ssnValid,
  },
  {
    kind: "ipv4",
    re: IPV4_RE,
    confidence: 0.75,
    validate: ipv4Valid,
  },
  {
    kind: "mac-address",
    re: MAC_RE,
    confidence: 0.85,
    validate: macValid,
  },
  {
    kind: "crypto-wallet",
    re: ETH_RE,
    confidence: 0.85,
  },
  {
    kind: "crypto-wallet",
    re: BTC_BECH32_RE,
    confidence: 0.85,
    validate: bech32Valid,
  },
  {
    kind: "crypto-wallet",
    re: BTC_LEGACY_RE,
    confidence: 0.85,
    validate: base58CheckValid,
  },
];

/** Находки международных PII и сетевых идентификаторов. */
export function detectIntlPii(text: string, excluded: readonly Range[]): Finding[] {
  if (!text) return [];
  return runRules(text, INTL_RULES, excluded);
}
