// Minion wiring of the spec 015 UI flow (terminal.run handler). Reached from fleet.ts startFleet next to
// wireTailMinion. STUB(T212): a no-op until T212 subscribes terminal.run.
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface UiMinionDeps {
  port: FleetCorePort;
  config: unknown;
  onError: (err: unknown) => void;
}

export function wireUiMinion(_deps: UiMinionDeps): Disposer {
  return async () => {};
}
