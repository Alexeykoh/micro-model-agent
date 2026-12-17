// Явные (pull) диагностики: LSP 3.17 `textDocument/diagnostic` и синхронный
// TypeScript `typescript.tsserverRequest` (TLS). Оба возвращают полный
// вердикт для текущей версии документа, поэтому не зависят от versionless
// push-дебаунса и не помечаются provisional.
import type { DiagnosticRecord, DocumentDiagnosticReport } from "./connection-types";
import type { LspDiagnostic } from "./types";
import type { LspClientLogger } from "./client-logger";
import { fetchTsServerDiagnostics } from "./ts-diagnostics";

type RequestFn = (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;

export async function pullDocumentDiagnostics(
  request: RequestFn,
  uri: string,
  version: number,
  timeoutMs: number,
  revision: number,
  logger?: LspClientLogger | null,
): Promise<DiagnosticRecord | null> {
  let report: DocumentDiagnosticReport | null = null;
  try {
    report = (await request(
      "textDocument/diagnostic",
      { textDocument: { uri } },
      timeoutMs,
    )) as DocumentDiagnosticReport | null;
  } catch (e) {
    logger?.debug(`LSP pull diagnostics failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  if (report?.kind !== "full") return null;
  return {
    version,
    revision,
    validatedRevision: revision,
    // Pull-ответ — явный и полный, в отличие от versionless push.
    unverified: false,
    diagnostics: (report.items ?? []) as LspDiagnostic[],
  };
}

export async function tsDocumentDiagnostics(
  request: RequestFn,
  uri: string,
  version: number,
  timeoutMs: number,
  revision: number,
): Promise<DiagnosticRecord | null> {
  const diagnostics = await fetchTsServerDiagnostics(request, uri, timeoutMs);
  if (!diagnostics) return null;
  return {
    version,
    revision,
    validatedRevision: revision,
    unverified: false,
    diagnostics,
  };
}
