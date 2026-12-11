// Человеческий URL для печати в терминале. `0.0.0.0`/`[::]` — не адрес
// назначения: браузер по нему не перейдёт. Берём первый non-internal IPv4
// (LAN-доступ), иначе `localhost`.
import { networkInterfaces } from "node:os";

/** Хост для ссылки: wildcard-бинды заменяются на LAN-IPv4 или localhost. */
export function displayHost(host: string): string {
  if (host !== "0.0.0.0" && host !== "::" && host !== "[::]") return host;
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return "localhost";
}

/** URL вида `http://<displayHost>:<port>`. */
export function displayUrl(host: string, port: number): string {
  return `http://${displayHost(host)}:${port}`;
}
