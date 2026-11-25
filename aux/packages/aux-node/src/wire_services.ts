// Starts the fleet and mission services of a real node with every handle used (card t_479ccc5d; replaces the
// discarded `await startFleet(serviceCtx)` in main.ts). Specification references:
// - specs/009-missions/tasks.md O9d hook (startFleet / startMissions), spec.md flow: create -> overlord plans ->
//   owner reviews -> start -> tasks dispatched to minions
// - docs/spec/03-architecture.md A8 (minion task intake), A9 (overlord dispatch)
//
// Wiring done here:
//   overlord  runTurn (local agent over the aux socket) -> fleet handle.plan and the mission goal judge;
//             web.createMission starts the planning turn (missions.ts); the dispatch tick runs inside startFleet;
//             /mission/ routes are mounted on the canvas server.
//   minion    AgentsPort (local agents over the aux socket) -> TaskRunner task turns.
// handlers (fleet.tasks.*, mission.*, plan tools) are served on the aux API through AuxApiServerOptions.extraHandlers
// (api.ts), passed from main.ts.

import type { CoreClient } from "@trellis/aux-sdk";
import { startFleet, type FleetCorePort, type FleetHandle, type Handler } from "./fleet.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { createAuxTurns, minionAgentsPort, overlordRunTurn, type AuxTurns } from "./wire_turns.ts";

export interface ServicesOptions {
  core: CoreClient | null;
  configDir?: string;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** The overlord canvas server (panes.canvas); /mission/ routes are mounted on it. */
  canvas?: Parameters<typeof mountMissionHttp>[0];
  /** Opens the aux.v1 turn client on first use (main.ts: connect to the aux socket). */
  connectTurns: () => Promise<AuxTurns>;
  /** Overlord agent that plans and judges (default: "overlord", else the first agent). */
  plannerAgent?: string;
  fleetCore?: FleetCorePort;
  missionsCore?: MissionsCorePort;
  tickMs?: number;
  pollMs?: number;
}

export interface ServicesHandle {
  fleet: FleetHandle | void;
  missions: MissionsHandle | void;
  /** Every handler the services offer (fleet.tasks.*, mission.*, plan and finding tools). */
  handlers: Record<string, Handler>;
  close(): Promise<void>;
}

export async function startServices(opts: ServicesOptions): Promise<ServicesHandle> {
  let turns: Promise<AuxTurns> | null = null;
  const getTurns = (): Promise<AuxTurns> => {
    turns ??= opts.connectTurns().catch((err) => {
      turns = null; // retry on the next turn
      throw err;
    });
    return turns;
  };
  const lazy: Pick<AuxTurns, "turn" | "cancel" | "listAgents"> = {
    turn: async (a, t, o) => (await getTurns()).turn(a, t, o),
    cancel: async (a, s) => (await getTurns()).cancel(a, s),
    listAgents: async () => (await getTurns()).listAgents(),
  };
  const runTurn = overlordRunTurn(lazy, opts.plannerAgent);
  const base = { core: opts.core, configDir: opts.configDir, stateDir: opts.stateDir, onError: opts.onError };

  const fleet = await startFleet({ ...base, runTurn, agents: minionAgentsPort(lazy), fleetCore: opts.fleetCore, tickMs: opts.tickMs });
  const missions = await startMissions({ ...base, runTurn, missionsCore: opts.missionsCore, pollMs: opts.pollMs });
  mountMissionHttp(opts.canvas, missions);

  return {
    fleet,
    missions,
    handlers: { ...(fleet ? fleet.handlers : {}), ...(missions ? missions.handlers : {}) },
    async close() {
      await fleet?.close();
      await missions?.close();
      if (turns) await (await turns.catch(() => null))?.close();
    },
  };
}

export { createAuxTurns };
