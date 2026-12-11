// Безопасное percent-декодирование для HTTP-слоёв (web и service).
//
// `decodeURIComponent` бросает `URIError` на битом escape (`%E0%A4%A`); в
// диспетчере запроса это необработанное исключение роняло бы листенер.
// Возвращаем `null`, чтобы вызывающий ответил `400`.

/** Декодирует URL-компонент; `null` — битый escape. */
export function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
