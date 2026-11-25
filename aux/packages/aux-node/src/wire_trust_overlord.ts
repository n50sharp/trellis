// Overlord trust-mode wiring (spec 012 design decisions 1, 2 and 7). STUB(T164): no-op until that card.
// Will: build the modes store, recommendations, correlator and audit, set them on the mission web service
// (router.trust), push mission.mode to minions and install the chat trust projector.
import type { FleetCorePort } from "./fleet.ts";
import type { TrustConfig } from "./config.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface TrustOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web); the trust service is set on it as `trust`. */
  router: unknown;
  missions: unknown;
  tasks: unknown;
  chat: unknown;
  config: TrustConfig;
  onError: (err: unknown) => void;
}

export function wireTrustOverlord(_deps: TrustOverlordDeps): Disposer {
  return () => {};
}
