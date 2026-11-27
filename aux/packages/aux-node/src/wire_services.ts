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
//   minion    AgentsPort (local agents over the aux socket) -> TaskRunner task turns; the T107 mission runner gets
//             the A10 pane controller as its AppHost (a web pane on the task's origin) and missionAgentPort (each tool
//             call is a task.progress step), and its agents/sender/storeResult wrap the TaskRunner (fleet.ts), so the
//             missions service starts first.
// handlers (fleet.tasks.*, mission.*, plan tools) are served on the aux API through AuxApiServerOptions.extraHandlers
// (api.ts), passed from main.ts.

import type { CoreClient } from "@trellis/aux-sdk";
import { startFleet, type FleetCorePort, type FleetHandle, type Handler } from "./fleet.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { createAuxTurns, minionAgentsPort, missionAgentPort, overlordRunTurn, type AuxTurns } from "./wire_turns.ts";
import type { AppHost } from "../../mission/src/runner/index.ts";

/** The slice of the A10 pane controller a mission task needs (panes.ts PaneController). */
export interface PaneOpener {
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string> }): Promise<{ pane: { pane_id: string } }>;
  close(paneId: string, reason: string): Promise<void>;
  /** Closes the open panes stamped with the task, except owner-opened ones; returns their ids. */
  closeForTask?(taskId: string, reason: string): Promise<string[]>;
  /** True while the pane is still open (a reused pane may have been closed by the owner or exited). */
  isOpen?(paneId: string): boolean;
  /** The action the owner refused in this task (one Deny covers the task), or undefined. */
  ownerDenied?(taskId: string): string | undefined;
  /** Spec 012: wireTrustMinion installs the trust-mode gate here. */
  setModeGate?(gate: import("../../pane/src/index.ts").ModeGate | null): void;
}

/**
 * Mission AppHost on the A10 controller: a web task opens a pane on its origin for the task's agent. A task reuses its pane
 * for the same app (one pane per task and origin), and every pane the task opened is closed when the task ends (done,
 * blocked or stopped: the runner calls close). Owner-opened panes (stamp source owner_open_app) never close here.
 */
export function paneAppHost(panes: PaneOpener): AppHost {
  const byTask = new Map<string, Map<string, string>>(); // task_id -> origin -> pane_id
  const taskOf = new Map<string, string>(); // pane_id -> task_id
  const originOf = (url: string): string => {
    try {
      return new URL(url).origin;
    } catch {
      return url;
    }
  };
  return {
    async open(p) {
      if (p.source !== "web" || !p.url) throw new Error(`no ${p.source} app host on this node`);
      const origin = originOf(p.url);
      const known = byTask.get(p.task_id)?.get(origin);
      if (known && (!panes.isOpen || panes.isOpen(known))) return { pane_id: known };
      // Every pane_action on this canvas carries the mission and task (decision 9).
      const opened = await panes.open({ agentId: p.agentId, sessionId: p.sessionId, url: p.url, stamp: { mission_id: p.mission_id, task_id: p.task_id } });
      const id = opened.pane.pane_id;
      let m = byTask.get(p.task_id);
      if (!m) byTask.set(p.task_id, (m = new Map()));
      m.set(origin, id);
      taskOf.set(id, p.task_id);
      return { pane_id: id };
    },
    async close(pane_id) {
      const task = taskOf.get(pane_id);
      if (!task) return panes.close(pane_id, "task_end");
      const ids = new Set([...(byTask.get(task)?.values() ?? [])]);
      byTask.delete(task);
      for (const id of ids) taskOf.delete(id);
      for (const id of ids) await panes.close(id, "task_end").catch(() => {});
      // Panes the agent opened itself (pane_open) under the same task stamp.
      await panes.closeForTask?.(task, "task_end");
    },
  };
}

export interface ServicesOptions {
  core: CoreClient | null;
  configDir?: string;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** Minion: the A10 pane controller (panes.controller); mission tasks open their app on it. */
  paneController?: PaneOpener | null;
  /** Overlord: the approvals Agent Chat lists with Approve / Deny (agent_control.ts, card t_340f7b05). */
  chatApprovals?: import("../../mission/src/assist/index.ts").ChatApprovals;
  /** The overlord canvas server (panes.canvas); /mission/ routes are mounted on it. */
  canvas?: Parameters<typeof mountMissionHttp>[0];
  /** Overlord: the browser extension (panes.browserExt); its routes are mounted on the canvas server and its tabs reach Agent Chat. */
  browserExt?: import("./browser_ext.ts").BrowserExtWiring | null;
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
  /** Agent bus methods the services offer (change.propose on a minion); main.ts hands them to the agent manager. */
  busHandlers: Record<string, (agent: string, params: unknown) => Promise<unknown>>;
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
  const lazy: Pick<AuxTurns, "turn" | "cancel" | "listAgents" | "steer"> = {
    turn: async (a, t, o) => (await getTurns()).turn(a, t, o),
    cancel: async (a, s) => (await getTurns()).cancel(a, s),
    listAgents: async () => (await getTurns()).listAgents(),
    steer: async (a, s, t, by) => (await getTurns()).steer(a, s, t, by),
  };
  const runTurn = overlordRunTurn(lazy, opts.plannerAgent);
  const base = { core: opts.core, configDir: opts.configDir, stateDir: opts.stateDir, onError: opts.onError };

  const missions = await startMissions({
    ...base,
    runTurn,
    missionsCore: opts.missionsCore,
    pollMs: opts.pollMs,
    missionAgent: missionAgentPort(lazy, opts.paneController?.ownerDenied ? { ownerDenied: (t) => opts.paneController!.ownerDenied!(t) } : {}),
    ...(opts.paneController ? { appHost: paneAppHost(opts.paneController), localPanes: opts.paneController } : {}),
    ...(opts.chatApprovals ? { chatApprovals: opts.chatApprovals } : {}),
    ...(opts.browserExt ? { browserTabs: () => opts.browserExt!.service.list() } : {}),
  });
  const fleet = await startFleet({
    ...base,
    runTurn,
    agents: minionAgentsPort(lazy),
    fleetCore: opts.fleetCore,
    tickMs: opts.tickMs,
    ...(opts.paneController ? { paneController: opts.paneController } : {}),
    ...(opts.chatApprovals ? { chatApprovals: opts.chatApprovals } : {}),
    ...(missions && missions.runner ? { missionRunner: missions.runner } : {}),
  });
  mountMissionHttp(opts.canvas, missions, opts.browserExt?.http);

  return {
    fleet,
    missions,
    handlers: { ...(fleet ? fleet.handlers : {}), ...(missions ? missions.handlers : {}) },
    busHandlers: fleet && fleet.busHandlers ? fleet.busHandlers : {},
    async close() {
      await fleet?.close();
      await missions?.close();
      if (turns) await (await turns.catch(() => null))?.close();
    },
  };
}

export { createAuxTurns };
