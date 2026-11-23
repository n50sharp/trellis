// Wave-0 hook (specs/009-missions/tasks.md O9d): aux-node main.ts calls startMissions(ctx) at start-up.
// Empty until wired: the sprint-9 mission services on the overlord: mission store, planner and the /mission/ routes (T106).

import type { CoreClient } from "@trellis/aux-sdk";

export interface MissionsContext {
  core: CoreClient | null;
  configDir?: string;
  stateDir?: string;
  onError?: (err: unknown) => void;
}

export interface MissionsHandle {
  close(): Promise<void>;
}

export async function startMissions(_ctx: MissionsContext): Promise<MissionsHandle | void> {}
