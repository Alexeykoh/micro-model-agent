// Фоновый context-probe веб-UI: bootstrap-промис резолвится лениво и светится
// в сайдбаре; старт сервера его не await'ит, чтобы медленный проб не задерживал бинд.
export interface ProbeValue {
  model: string;
  actual: number;
}

/**
 * Подписывается на bootstrap context-probe в фон: `onResolve` получает значение
 * при готовности (`null` — проба не удалась). Без промиса ничего не делает —
 * сайдбар рисует прочерк `pending`.
 */
export function trackContextProbe(
  probePromise: Promise<ProbeValue | null> | undefined,
  onResolve: (value: ProbeValue | null) => void,
): void {
  if (!probePromise) return;
  void probePromise.then(onResolve).catch(() => onResolve(null));
}

/**
 * То же, что trackContextProbe, плюс вызов onChange при реальном изменении
 * результата — чтобы UI перерисовал «auto / 32K» после резолва пробы.
 */
export function trackContextProbeLive(
  probePromise: Promise<ProbeValue | null> | undefined,
  current: () => ProbeValue | null | undefined,
  set: (value: ProbeValue | null) => void,
  onChange: () => void,
): void {
  trackContextProbe(probePromise, (p) => {
    const prev = current();
    const changed = p !== null && (prev == null || prev.actual !== p.actual || prev.model !== p.model);
    set(p);
    if (changed) onChange();
  });
}
