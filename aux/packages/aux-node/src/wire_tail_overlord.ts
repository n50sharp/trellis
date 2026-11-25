// Overlord wiring of the spec 013 tail: rules, traces, backup schedule, update rollout (tasks.md; filled by T182).
// Reached from missions.ts startMissions next to wireTrustOverlord. STUB(T182): a no-op until then.
import type { TailConfig } from "./config.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface TailOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web). */
  router: unknown;
  /** The replicated ledger reader. */
  ledger: unknown;
  /** fleet.status through the core port. */
  fleetStatus: () => Promise<unknown>;
  config: TailConfig;
  onError: (err: unknown) => void;
}

export function wireTailOverlord(_deps: TailOverlordDeps): Disposer {
  return () => {};
}
