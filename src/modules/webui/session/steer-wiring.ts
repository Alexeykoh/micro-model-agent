// Late-binds the per-session steering inbox to a freshly created runner.
import type { RuntimeState, SseTransport } from "../state";
import type { SessionRunner } from "../../../core/bootstrap/session-runner";
import type { SteerEvent, SteerPort } from "../../../core/api/steer";
import { steerInbox } from "../../../runtime/run-pool/pool-steer";
import { pushSteer } from "./steer-events";

export function bindSteer(
  runner: SessionRunner,
  s: RuntimeState & SseTransport,
  sessionId: string,
): void {
  const agent = runner.agent as {
    setSteerPort?: (
      port: SteerPort,
      id: string,
      events?: (e: SteerEvent) => void,
    ) => void;
  };
  agent.setSteerPort?.(steerInbox(s.pool), sessionId, (e) => pushSteer(s, e));
}
