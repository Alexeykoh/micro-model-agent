/**
 * Кодовые имена релизов — запоминающиеся подписи версий, как у macOS
 * (`Golden Gate`). Имя не влияет на совместимость и не парсится машинами:
 * это только человекочитаемая подпись в CLI, вебе и CHANGELOG.
 */
export interface ReleaseInfo {
  /** Коднейм (`Service way`). */
  codename: string;
  /** Ключ i18n с описанием релиза — попадает в подсказку бейджа в вебе. */
  descriptionKey: string;
}

const RELEASES: Readonly<Record<string, ReleaseInfo>> = {
  "0.26.6": {
    codename: "Service way",
    descriptionKey: "web.release.0_26_6",
  },
  "0.26.7": {
    codename: "core-ore",
    descriptionKey: "web.release.0_26_7",
  },
  "0.27.2": {
    codename: "@corp vibes",
    descriptionKey: "web.release.0_27_2",
  },
};

/** Возвращает информацию о релизе по точной версии из package.json (без `v`). */
export function getReleaseInfo(version: string): ReleaseInfo | null {
  return RELEASES[version] ?? null;
}

/**
 * Возвращает кодовое имя для точной версии из package.json (без префикса `v`).
 * Для версии без имени — `null`: поверхность оставляет вывод прежним.
 */
export function getReleaseCodename(version: string): string | null {
  return getReleaseInfo(version)?.codename ?? null;
}

/** Ключ i18n с описанием релиза; `null`, если у версии нет подписи. */
export function getReleaseDescriptionKey(version: string): string | null {
  return getReleaseInfo(version)?.descriptionKey ?? null;
}

/**
 * Человекочитаемая подпись версии: `0.26.6 "Service way"`.
 * Для версии без имени возвращает саму версию.
 */
export function formatReleaseVersion(version: string): string {
  const codename = getReleaseCodename(version);
  return codename ? `${version} "${codename}"` : version;
}
