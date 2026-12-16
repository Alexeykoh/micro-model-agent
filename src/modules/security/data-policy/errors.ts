/** Типизированная ошибка пресечения egress (recoverable-диагностика, INV-D4). */
export class EgressBlockedError extends Error {
  readonly module = "security.data-policy";
  readonly operation = "egress.sanitize";
  readonly kind = "egress_blocked";
  constructor(reason: string) {
    super(`Egress blocked: ${reason}`);
    this.name = "EgressBlockedError";
  }
}
