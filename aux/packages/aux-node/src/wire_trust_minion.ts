// Minion trust-mode wiring (spec 012 design decisions 1 and 2). STUB(T163): no-op until that card.
// Will: subscribe to mission.mode, keep the newest mode per mission and minion, and install the pane mode gate
// on the controller (setModeGate); also records recommendations drafted by the gate.
import type { ModeGate } from "../../pane/src/index.ts";
import type { FleetCorePort } from "./fleet.ts";

export type Disposer = () => void | Promise<void>;

export interface TrustMinionDeps {
  port: FleetCorePort;
  /** The A10 pane controller of this node (null when the node has no panes). */
  paneController: { setModeGate?(gate: ModeGate | null): void } | null | undefined;
  onError: (err: unknown) => void;
}

export function wireTrustMinion(_deps: TrustMinionDeps): Disposer {
  return () => {};
}
