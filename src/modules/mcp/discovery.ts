// Фоновый discovery MCP-тулов: коннект, таймаут и классификация отказов.
// Вынесено из `module.ts` (правило ≤300): модуль владеет состоянием, этот файл —
// протокол опроса серверов.
import { MCPClient } from "./client";
import type { MCPServerConfig } from "./registry";
import type { DiscoveredTool } from "./tool-shape";
import type { Logger } from "../../logger/app-logger";

/** Живое состояние модуля, нужное фоновой discovery (без доступа к приватным полям). */
export interface DiscoveryState {
  readonly discovered: DiscoveredTool[];
  readonly connections: Map<string, MCPClient>;
  /** Жёсткие отказы: сервер снят с обслуживания до рестарта. */
  readonly failedServers: Set<string>;
  /** Таймауты: сервер доступен для lazy connect. */
  readonly timedOutServers: Set<string>;
  readonly timeoutMs: number;
  readonly logger?: Logger;
  isDisposed(): boolean;
}

/**
 * Таймаут протокола — мягкий отказ: сервер мог просто не уложиться в холодный
 * старт. Классификация только по источнику ошибки (таймер discovery) неполная —
 * handshake тоже может истечь раньше бюджета discovery, если в конфиге задан
 * короткий `timeout`. Такой сервер остаётся доступным через `<server>_connect`,
 * а не вычёркивается на всю сессию.
 */
export function isTimeoutError(e: unknown): boolean {
  return e instanceof Error && /timeout/i.test(e.message);
}

/** Закрыть клиента, не роняя вызывающий путь; причину — в лог. */
export async function dropClient(
  serverName: string,
  client: MCPClient,
  logger?: Logger,
): Promise<void> {
  try {
    await client.disconnect();
  } catch (e: unknown) {
    logger?.warn(`disconnect "${serverName}" failed`, { error: String(e) });
  }
}

/** Параллельный опрос всех серверов с общим бюджетом на каждый. */
export async function discoverAllTools(
  serverConfigs: Map<string, MCPServerConfig>,
  state: DiscoveryState,
): Promise<void> {
  await Promise.all(
    [...serverConfigs].map(async ([serverName, serverConfig]) => {
      if (state.isDisposed() || state.failedServers.has(serverName)) return;
      const client = new MCPClient(serverConfig);
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          (async () => {
            await client.connect();
            // Опоздавшее подключение после teardown закрываем.
            if (state.isDisposed()) {
              await dropClient(serverName, client, state.logger);
              return;
            }
            const tools = await client.listTools();
            if (timedOut || state.isDisposed()) {
              await dropClient(serverName, client, state.logger);
              return;
            }
            state.connections.set(serverName, client);
            for (const tool of tools) {
              state.discovered.push({
                serverName,
                toolName: tool.name,
                description: tool.description || `Tool on MCP server "${serverName}"`,
                inputSchema: (tool.inputSchema as Record<string, unknown>) || {},
              });
            }
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(new Error("discovery timeout"));
            }, state.timeoutMs);
            // Фоновый таймаут не должен держать процесс (one-shot).
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
      } catch (e: unknown) {
        // Таймаут — не приговор: холодный старт npx может не уложиться.
        // Сервер остаётся в конфигах, чтобы `connect`-плейсхолдер подключил его
        // позже по требованию. Жёсткие ошибки (spawn/exit/протокол) снимают
        // сервер с обслуживания.
        if (timedOut || isTimeoutError(e)) {
          state.timedOutServers.add(serverName);
          const reason = timedOut
            ? `discovery timed out after ${state.timeoutMs} ms`
            : e instanceof Error
              ? e.message
              : String(e);
          state.logger?.warn(
            `MCP server "${serverName}" ${reason}; left available for on-demand connect`,
          );
        } else {
          state.failedServers.add(serverName);
          state.logger?.warn(
            `MCP server "${serverName}" init failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        await dropClient(serverName, client, state.logger);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );
}
