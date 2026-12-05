/**
 * Кодовые имена релизов — запоминающиеся подписи версий, как у macOS
 * (`Golden Gate`). Имя не влияет на совместимость и не парсится машинами:
 * это только человекочитаемая подпись в CLI, вебе и CHANGELOG.
 */
const RELEASE_CODENAMES: Readonly<Record<string, string>> = {
  "0.26.6": "Service way",
};

/**
 * Возвращает кодовое имя для точной версии из package.json (без префикса `v`).
 * Для версии без имени — `null`: поверхность оставляет вывод прежним.
 */
export function getReleaseCodename(version: string): string | null {
  return RELEASE_CODENAMES[version] ?? null;
}

/**
 * Человекочитаемая подпись версии: `0.26.6 "Service way"`.
 * Для версии без имени возвращает саму версию.
 */
export function formatReleaseVersion(version: string): string {
  const codename = getReleaseCodename(version);
  return codename ? `${version} "${codename}"` : version;
}
