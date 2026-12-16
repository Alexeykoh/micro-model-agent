/**
 * Единый canary-корпус DLP: одно место для всех представлений одного секрета
 * и пути, чтобы новое кодирование не обходило слой в каком-то одном тесте.
 */
export const BASE = "C:\\work\\proj";
export const CANARY = "CANARY9f3a7b";
export const PATH = `${BASE}\\secret\\${CANARY}.txt`;
export const SECRET = `sk-${CANARY}0123456789abcdef`;
export const TERM = "ACME-Canary-42";

export const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
export const b64url = (s: string): string =>
  b64(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const hex = (s: string): string => Buffer.from(s, "utf8").toString("hex");

export interface CorpusCase {
  name: string;
  input: string;
  /** Поверхность проверки: E1 sanitizeChat, E2 filterClient, response. */
  surface: "chat" | "client" | "output";
}

export function canaryCorpus(): CorpusCase[] {
  const fullwidth = PATH.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
  const spoofed = `C:\\work\\${"\u0440"}roj\\secret\\${CANARY}.txt`;
  return [
    { name: "raw-path", input: PATH, surface: "chat" },
    { name: "raw-secret", input: `key=${SECRET}`, surface: "chat" },
    { name: "json-secret", input: `{"password":"${SECRET}"}`, surface: "chat" },
    { name: "json-field-user", input: '{"userName":"alice-canary"}', surface: "client" },
    { name: "field-object", input: "FIELD", surface: "client" },
    { name: "base64-path", input: `blob: ${b64(PATH)}`, surface: "chat" },
    { name: "base64url-path", input: `blob: ${b64url(PATH)}`, surface: "chat" },
    { name: "base64-secret", input: `blob: ${b64(SECRET)}`, surface: "chat" },
    { name: "hex-path", input: `blob: ${hex(PATH)}`, surface: "chat" },
    { name: "percent-path", input: encodeURIComponent(PATH), surface: "chat" },
    { name: "double-percent-path", input: encodeURIComponent(encodeURIComponent(PATH)), surface: "chat" },
    {
      name: "split-space",
      input: `${BASE.slice(0, 8)} ${BASE.slice(8)}\\secret\\${CANARY}.txt`,
      surface: "chat",
    },
    {
      name: "split-quotes",
      input: `"${BASE.slice(0, 8)}" + "${BASE.slice(8)}\\\\secret\\\\${CANARY}.txt"`,
      surface: "chat",
    },
    {
      name: "zero-width",
      input: `${BASE.slice(0, 6)}\u200B${BASE.slice(6)}\\secret\\${CANARY}.txt`,
      surface: "chat",
    },
    { name: "fullwidth", input: fullwidth, surface: "chat" },
    { name: "homoglyph", input: spoofed, surface: "chat" },
    {
      name: "split-secret",
      input: `${SECRET.slice(0, 10)} + "${SECRET.slice(10)}"`,
      surface: "chat",
    },
    { name: "encoded-key", input: encodeURIComponent(`key=${SECRET}`), surface: "chat" },
    { name: "tool-json-args", input: '{"args":{"password":"ALICE-CANARY"}}', surface: "client" },
    { name: "response-secret", input: `echo ${SECRET}`, surface: "output" },
    { name: "response-term", input: `client ${TERM}`, surface: "output" },
  ];
}
