// Политика запросов браузера: SSRF применяется ко ВСЕМ сетевым запросам, а не
// только к стартовой навигации (аудит W2). Не-сетевые схемы (data/blob/about)
// пропускаем: они не ходят наружу.
import type { NetworkSecurityConfig } from "../../config/types";
import { isUrlAllowedAsync } from "../security/network-validator";

/** Схемы без выхода в сеть: inline-данные, blob-URL, about:blank. */
const OFFLINE_SCHEME_RE = /^(data|blob|about):/i;

/** Схема с явным `//` (http://, ws://, ftp://) — кандидат на сетевую проверку. */
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Разрешён ли сетевой запрос браузера (редирект, subresource, клик).
 * `http(s)` проходит SSRF-политику с DNS; прочие сетевые схемы — блок;
 * `data/blob/about` — разрешены без сети.
 */
export async function isBrowserRequestAllowed(
  rawUrl: string,
  networkSecurity?: NetworkSecurityConfig,
): Promise<{ allowed: boolean; reason?: string }> {
  if (OFFLINE_SCHEME_RE.test(rawUrl)) return { allowed: true };
  if (!SCHEME_RE.test(rawUrl) && !/^https?:/i.test(rawUrl)) {
    return { allowed: false, reason: `scheme not allowed: ${rawUrl}` };
  }
  let protocol: string;
  try {
    protocol = new URL(rawUrl).protocol.toLowerCase();
  } catch {
    return { allowed: false, reason: `invalid URL: ${rawUrl}` };
  }
  if (protocol !== "http:" && protocol !== "https:") {
    return { allowed: false, reason: `scheme not allowed: ${protocol}` };
  }
  return isUrlAllowedAsync(rawUrl, networkSecurity);
}
