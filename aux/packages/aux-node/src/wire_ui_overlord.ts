// Overlord wiring of the spec 015 UI flow (welcome, assist, team, terminal). Reached from missions.ts startMissions
// next to wireTailOverlord. STUB(T211): a no-op until T211 builds the services and routes.
import type { RunTurnFn } from "../../mission/src/plan/index.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface UiOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web). */
  router: unknown;
  /** The replicated ledger reader. */
  ledger: unknown;
  /** fleet.status through the core port. */
  fleetStatus: () => Promise<unknown>;
  /** The overlord agent turn function missions.ts builds from wire_turns.ts; absent without a model. */
  runTurn?: RunTurnFn;
  config: unknown;
  onError: (err: unknown) => void;
}

export function wireUiOverlord(_deps: UiOverlordDeps): Disposer {
  return async () => {};
}
