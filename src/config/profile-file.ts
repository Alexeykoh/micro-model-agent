/**
 * Чтение config profile из JSON-текста (H02 §5.2): синтаксис и форма файла.
 * Семантика слоёв — в `profile-validation.ts`; значение секрета не печатается.
 */
import type {
  ConfigProfileFile,
  ConfigProfileIssue,
} from "./profile-types";
import { readConfigProfile } from "./profile-validation";

export interface ParsedProfile {
  profile?: string;
  version: number;
  layers: import("./profile-types").ConfigProfileLayer[];
  issues: ConfigProfileIssue[];
}

interface ParsedJson {
  value: unknown;
  issues: ConfigProfileIssue[];
}

/** JSON-парсинг профиля без throw: синтаксис — issue, а не падение CLI/boot. */
export function parseConfigProfileJson(text: string): ParsedJson {
  try {
    return { value: JSON.parse(text), issues: [] };
  } catch (error) {
    return {
      value: null,
      issues: [
        {
          code: "json-invalid",
          path: "$",
          message: error instanceof Error ? error.message : "invalid JSON",
        },
      ],
    };
  }
}

/** Разбор файла профиля целиком (JSON-текст → модель + ошибки). */
export function parseConfigProfile(text: string): ParsedProfile & { file: ConfigProfileFile | null } {
  const parsed = parseConfigProfileJson(text);
  const profile = readConfigProfile(parsed.value);
  const issues = [...parsed.issues, ...profile.issues];
  const file: ConfigProfileFile | null =
    issues.length === 0
      ? {
          version: profile.version,
          layers: profile.layers,
          ...(profile.profile ? { profile: profile.profile } : {}),
        }
      : null;
  return { ...profile, issues, file };
}
