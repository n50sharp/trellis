// Wave-0 hook (specs/009-missions/tasks.md O9d): aux-node main.ts calls startFleet(ctx) at start-up.
// Empty until wired: the sprint-9 fleet services: on the overlord the A9 queue and dispatch, on a minion the A8 task intake and the log.tail handler (T106).

import type { CoreClient } from "@trellis/aux-sdk";

export interface FleetContext {
  core: CoreClient | null;
  configDir?: string;
  stateDir?: string;
  onError?: (err: unknown) => void;
}

export interface FleetHandle {
  close(): Promise<void>;
}

export async function startFleet(_ctx: FleetContext): Promise<FleetHandle | void> {}
