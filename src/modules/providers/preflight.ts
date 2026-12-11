// Preflight провайдера: дешёвый chat-probe (max_tokens=1) перед LLM-входами.
import type { ProviderConfig } from "../../config/types";
import { errMsg } from "../../utils";

/** Конфиг preflight-пробы: куда стучаться и какую модель спрашивать. */
export interface PreflightConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Тип провайдера: opencode-go/zen требуют `x-opencode-session`. */
  providerType?: string;
}

/** Итог пробы: ok / недоступен / нет модели / таймаут. */
export type PreflightReason = "ok" | "unreachable" | "no-model" | "timeout";

/** Результат preflight: успех, причина, длительность в мс. */
export interface PreflightResult {
  ok: boolean;
  reason: PreflightReason;
  ms: number;
  /** Сырая причина отказа (401/DNS/таймаут) — для журнала, не для чата. */
  error?: string;
}

export interface PreflightOptions {
  timeoutMs?: number;
  /** Тестовый шов: возвращает непустой текст, если модель отвечает. */
  probe?: (cfg: PreflightConfig, timeoutMs: number) => Promise<string>;
  /** Куда писать нечитаемое тело ошибки провайдера (не только статус). */
  log?: (message: string) => void;
}

/** Одна запись и форма провайдера, достаточная для выбора активной записи. */
type TargetEntry = { label?: string; type: string; baseUrl: string; apiKey?: string };
type ProviderTarget = {
  active?: string;
  entries?: TargetEntry[];
  type: string;
  baseUrl: string;
  apiKey?: string;
};

/** Активная запись: сначала по лейблу/типу, затем первая; legacy — без записи. */
function activeEntry(provider: ProviderTarget): TargetEntry | undefined {
  const entries = provider.entries ?? [];
  if (entries.length === 0) return undefined;
  const active = provider.active;
  return (
    entries.find((e) => (e.label ?? e.type) === active) ??
    entries.find((e) => e.type === active) ??
    entries[0]
  );
}

/** Base URL + ключ активного провайдера (сначала entries, потом legacy). */
export function resolveProviderTarget(provider: ProviderTarget): {
  baseUrl: string;
  apiKey: string;
} {
  const entry = activeEntry(provider);
  if (entry) return { baseUrl: entry.baseUrl, apiKey: entry.apiKey ?? "" };
  return { baseUrl: provider.baseUrl, apiKey: provider.apiKey ?? "" };
}

/** Тип активного провайдера: `probeChat` шлёт `x-opencode-session` для Zen/Go. */
function resolveProviderType(provider: ProviderTarget): string {
  return activeEntry(provider)?.type ?? provider.type;
}

/** Минимальная форма для preflight активного провайдера из конфига. */
export interface PreflightContext {
  config: { provider: ProviderConfig; model: string };
  /** Куда записать причину отказа: app.jsonl/session.jsonl, не только в чат. */
  logger?: { logSilent(level: "debug" | "info" | "warn" | "error", msg: string): void };
  /** Таймаут пробы, мс; по умолчанию — дефолт `preflightProvider` (3 с). */
  timeoutMs?: number;
}

/** Резолв активного провайдера из конфига, затем его preflight. */
export async function preflightFromConfig(ctx: PreflightContext): Promise<PreflightResult> {
  const target = resolveProviderTarget(ctx.config.provider);
  const result = await preflightProvider(
    {
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: ctx.config.model,
      // Тип активной записи нужен probeChat для sticky-заголовка Zen/Go.
      providerType: resolveProviderType(ctx.config.provider),
    },
    { timeoutMs: ctx.timeoutMs, log: (message) => ctx.logger?.logSilent("debug", message) },
  );
  if (!result.ok) {
    ctx.logger?.logSilent(
      "warn",
      `Provider preflight failed for "${ctx.config.model}" (${result.reason}, ${result.ms}ms): ${result.error ?? "no details"}`,
    );
  }
  return result;
}

/**
 * Ответ провайдера получен, но текст пуст: reasoning-модель на `max_tokens: 1`
 * отдаёт пустой `content` (и часто без `reasoning_content`). Это не «модели
 * нет»: незагруженная модель отвечает 4xx, а 200 с `choices[0]` значит, что
 * запрос принят и генерация состоялась.
 */
export const PROBE_ANSWERED = "ok";

/** Минимальная дешёвая chat-проба: подтверждает, что модель загружена. */
export async function probeChat(
  cfg: PreflightConfig,
  timeoutMs: number,
  log?: (message: string) => void,
): Promise<string> {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    "Content-Type": "application/json",
  };
  // OpenCode Zen/Go маршрутизируют запрос по sticky-сессии и без заголовка
  // отвечают 400 MissingSessionID — как и основной провайдер.
  if (cfg.providerType === "opencode-zen" || cfg.providerType === "opencode-go") {
    headers["x-opencode-session"] = `mma-probe-${process.pid}-${Date.now()}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "user", content: "ok" }],
        max_tokens: 1,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      // Тело ошибки (401/400) объясняет причину лучше, чем голый статус:
      // «requires an API key», «invalid model» и т.п.
      let detail = "";
      try {
        detail = (await resp.text()).replace(/\s+/g, " ").trim().slice(0, 300);
      } catch (bodyErr: unknown) {
        // Тело недоступно — причина не теряется: и в лог, и в текст ошибки пробы.
        log?.(`Provider error body unreadable after HTTP ${resp.status}: ${errMsg(bodyErr)}`);
        throw new Error(`HTTP ${resp.status} (body unreadable: ${errMsg(bodyErr)})`);
      }
      throw new Error(detail ? `HTTP ${resp.status}: ${detail}` : `HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    const choice = data.choices?.[0];
    if (!choice) return "";
    const msg = choice.message;
    return msg?.content || msg?.reasoning_content || PROBE_ANSWERED;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Проверить, что провайдер отвечает и модель загружена. Один chat-вызов с
 * max_tokens=1 (стоимость пренебрежима). Не висит: ограничен timeoutMs.
 */
export async function preflightProvider(
  cfg: PreflightConfig,
  opts: PreflightOptions = {},
): Promise<PreflightResult> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const probe = opts.probe ?? ((cfg: PreflightConfig, ms: number) => probeChat(cfg, ms, opts.log));
  const start = Date.now();
  try {
    const text = await probe(cfg, timeoutMs);
    const ms = Date.now() - start;
    return text
      ? { ok: true, reason: "ok", ms }
      : { ok: false, reason: "no-model", ms, error: "provider returned no content" };
  } catch (err) {
    const ms = Date.now() - start;
    const message = errMsg(err);
    const reason: PreflightReason = /abort|timeout/i.test(message) ? "timeout" : "unreachable";
    return { ok: false, reason, ms, error: message };
  }
}
