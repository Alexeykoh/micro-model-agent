// `GET /api/models` вынесен из `config-api.ts` (правило 6 ≤300 строк).
// Реэкспорт из `config-api.ts` сохранён, импортёры не меняются.
import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "../util";
import { buildReasoningView } from "./reasoning-view";
import { capabilitiesBody } from "./capabilities-body";
import type {
  ConfigStore,
  RuntimeState,
  HttpTransport,
  SseTransport,
} from "../state";
/** `GET /api/models[?provider=<name>]` — id моделей провайдера (по умолчанию активного). */
export function handleModelsGet(
  req: IncomingMessage,
  res: ServerResponse,
  s: ConfigStore & RuntimeState & HttpTransport & SseTransport,
): void {
  if (!s.knownModels) {
    sendJson(res, 503, { error: "models_unavailable" });
    return;
  }
  // `?provider=` — модели конкретной записи (страница экспертов): первый
  // запрос к незакешированной записи отвечает `loading: true`.
  let provider: string | null = null;
  let refresh = false;
  try {
    const params = new URL(req.url ?? "/", "http://localhost").searchParams;
    provider = params.get("provider");
    refresh = params.get("refresh") === "1";
  } catch {
    /* битый URL — активный провайдер */
  }
  if (provider && s.knownModelsFor) {
    const resolved = s.knownModelsFor(provider);
    sendJson(res, 200, { models: resolved.models, loading: resolved.loading, provider });
    return;
  }
  // `reasoning` аддитивен и выводится на запрос из живого конфига, так что ряд
  // селекторов всегда отражает активных провайдера+модель без reconfigure-обвязки.
  // Без wired конфига опускается (легаси-стабы).
  const activeState = s.knownModelsState?.();
  // «Повторить» после ошибки: GET сам запускает новую попытку (иначе кнопка
  // возвращала бы тот же error из кеша) и отвечает `loading`, чтобы клиент
  // продолжил опрос.
  const retrying =
    activeState?.error === true && !activeState.loading && !!s.knownModelsRefresh;
  // Явное «обновить список»: переспрашиваем провайдера даже когда список готов.
  const forced = refresh && !activeState?.loading && !!s.knownModelsRefresh;
  if (forced || retrying) void s.knownModelsRefresh!();
  const body: Record<string, unknown> = {
    models: activeState?.models ?? s.knownModels(),
  };
  if (forced || retrying) body.refreshStarted = true;
  if (activeState) {
    // Честные состояния: «грузится» и «не ответил» не маскируются под пустой
    // список (UI иначе говорит «провайдер не сообщил моделей» во всех случаях).
    body.loading = retrying ? true : activeState.loading;
    body.error = retrying ? false : activeState.error === true;
  }
  if (s.config) {
    const probe = s.providerReasoning?.();
    // Холодная llama-swap-модель не отдала /props на старте — стратегия осталась
    // из пресета. Читающий запрос даёт бэкенду ещё один шанс; успех публикует
    // SSE `models`, и клиент перечитает снимок (INV-R2/R7).
    if (probe?.needsReprobe === true && s.refreshProviderCapabilities) {
      void s.refreshProviderCapabilities();
    }
    body.reasoning = buildReasoningView(s.config, {
      reachable: s.providerReachable?.(),
      strategy: probe?.strategy as never,
      levels: probe?.levels,
      reasoningOff: probe?.reasoningOff,
      defaultLevel: probe?.defaultLevel,
    });
    // Capabilities активной модели для чипа композера. Отдельного запроса нет:
    // композер и так перечитывает список моделей после смены пары.
    const capabilities = capabilitiesBody(probe);
    if (capabilities) body.capabilities = capabilities;
  }
  sendJson(res, 200, body);
}
