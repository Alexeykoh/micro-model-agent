// Модуль сессии: стабильный системный блок (id/имя/модель/окно) + плагин-заглушка.
// Блок модельный — английский, чтобы не смешивать языки в системном промпте.
import type { AgentModule, AgentPlugin } from "../types";
import type { PromptBlock } from "../../core/types";
import type { SessionManager } from "./manager";

/** Модуль сессии: системный блок со стабильными полями + пустой плагин. */
export class SessionModule implements AgentModule {
  name = "session";

  private manager: SessionManager;

  constructor(manager: SessionManager) {
    this.manager = manager;
  }

  getSystemPromptBlock(): PromptBlock | null {
    const meta = this.manager.getActiveMeta();
    if (!meta) return null;
    // Стабильно на сессию: id/модель/окно между ходами не меняются. Имя НЕ
    // включаем намеренно: авто-заголовок переименовывает сессию посреди хода,
    // и изменение системного сегмента рвёт общий префикс (KV-кеш). Живые поля
    // (имя, счётчик сообщений) отдаёт тул session_info.
    return {
      content:
        `[Session: ${meta.id} | model: ${meta.model} | ` +
        `context: ${meta.contextWindow} tokens]`,
      priority: "low",
      essential: false,
      estimatedTokens: 20,
    };
  }

  getPlugin(): AgentPlugin {
    return {
      name: "session",
      description: "session lifecycle and transcript logging",
    };
  }
}
