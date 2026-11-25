// Minion wiring of update.offer to the updater (spec 013 tasks.md; filled by T183).
// Reached from fleet.ts startFleet (minion branch) next to wireTrustMinion. STUB(T183): a no-op until then.
import type { TailConfig } from "./config.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

/** The minion task intake as the updater drains it. */
export interface IntakeHandle {
  pause(): void;
  resume(): void;
  running(): number;
}

export interface TailMinionDeps {
  port: FleetCorePort;
  intake: IntakeHandle;
  config: TailConfig;
  onError: (err: unknown) => void;
}

export function wireTailMinion(_deps: TailMinionDeps): Disposer {
  return () => {};
}
