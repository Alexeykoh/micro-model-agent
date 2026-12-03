// Человекочитаемая причина провала listen: движок отдаёт голый код без подсказки.
import { t } from "../../i18n/index";

/**
 * EADDRINUSE — самая частая ошибка запуска веба; называем порт и даём выход.
 * Остальные ошибки bind оставляем как есть: их сообщение и так информативно.
 */
export function listenError(err: unknown, host: string, port: number): Error {
  if (err instanceof Error && "code" in err && err.code === "EADDRINUSE") {
    const message = t("cli.web_port_in_use", { port, host });
    return Object.assign(new Error(message, { cause: err }), { code: "EADDRINUSE" });
  }
  return err instanceof Error ? err : new Error(String(err));
}
