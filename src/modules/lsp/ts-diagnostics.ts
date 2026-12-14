// Синхронная pull-диагностика TypeScript через `typescript-language-server`
// команду `typescript.tsserverRequest`. TLS/типизированный tsserver не шлёт
// versionless push, когда набор диагностик не изменился (clean→clean), из-за
// чего push-ожидание упиралось в таймаут. Явный запрос даёт вердикт для
// текущей версии документа без ожидания дебаунса и без provisional-шума.
import type { LspDiagnostic } from "./types";

interface TsServerPosition {
  line?: number;
  offset?: number;
}

interface TsServerDiagnostic {
  start?: TsServerPosition;
  end?: TsServerPosition;
  text?: string;
  code?: number | string;
  category?: string;
}

interface TsServerResponse {
  success?: boolean;
  body?: unknown;
}

const TS_LANGUAGE_IDS = new Set([
  "typescript",
  "typescriptreact",
  "javascript",
  "javascriptreact",
]);

export function isTsLanguage(languageId: string): boolean {
  return TS_LANGUAGE_IDS.has(languageId);
}

function severityOf(category: string | undefined): number {
  if (category === "error") return 1;
  if (category === "warning") return 2;
  if (category === "suggestion") return 3;
  return 3;
}

function toLspDiagnostic(raw: TsServerDiagnostic): LspDiagnostic | null {
  if (!raw || typeof raw.text !== "string") return null;
  const startLine = Math.max(0, (raw.start?.line ?? 1) - 1);
  const startChar = Math.max(0, (raw.start?.offset ?? 1) - 1);
  const endLine = Math.max(startLine, (raw.end?.line ?? startLine + 1) - 1);
  const endChar = Math.max(0, (raw.end?.offset ?? startChar + 1) - 1);
  return {
    severity: severityOf(raw.category),
    code: raw.code,
    message: raw.text,
    source: "typescript",
    range: {
      start: { line: startLine, character: startChar },
      end: { line: endLine, character: endChar },
    },
  };
}

type RequestFn = (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;

/**
 * Собрать syntactic + semantic диагностики файла через tsserverRequest.
 * null — команда недоступна/не ответила: вызывающий откатывается на push.
 */
export async function fetchTsServerDiagnostics(
  request: RequestFn,
  uri: string,
  timeoutMs: number,
): Promise<LspDiagnostic[] | null> {
  const out: LspDiagnostic[] = [];
  let anyOk = false;
  for (const command of ["syntacticDiagnosticsSync", "semanticDiagnosticsSync"]) {
    let response: TsServerResponse | null;
    try {
      response = (await request(
        "workspace/executeCommand",
        { command: "typescript.tsserverRequest", arguments: [command, { file: uri }] },
        timeoutMs,
      )) as TsServerResponse | null;
    } catch {
      return null;
    }
    if (!response || response.success === false || !Array.isArray(response.body)) {
      if (!anyOk) return null;
      continue;
    }
    anyOk = true;
    for (const raw of response.body as TsServerDiagnostic[]) {
      const diag = toLspDiagnostic(raw);
      if (diag) out.push(diag);
    }
  }
  if (!anyOk) return null;
  const seen = new Set<string>();
  return out.filter((d) => {
    const key = `${d.range.start.line}:${d.range.start.character}:${d.code ?? ""}:${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
