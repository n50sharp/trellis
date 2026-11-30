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

import os from "node:os";
import type { CoreClient } from "@trellis/aux-sdk";
import { SHARED_SKILLS_ENV } from "@trellis/skills";
import { installStarterSkills, syncSharedSkills, sharedSkillsDir, startSkillsSync, upgradeOldToolsets } from "./skills_home.ts";
import { startFleet, type FleetCorePort, type FleetHandle, type Handler } from "./fleet.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { createAuxTurns, minionAgentsPort, missionAgentPort, overlordRunTurn, type AuxTurns } from "./wire_turns.ts";
import type { AppHost } from "../../mission/src/runner/index.ts";
import { prepareRulesHome } from "./rules_home.ts";
import { execApprovalBusHandlers } from "./agent_control.ts";
import { prepareMcpHome } from "./mcp_home.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";

/** The slice of the A10 pane controller a mission task needs (panes.ts PaneController). */
export interface PaneOpener {
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string> }): Promise<{ pane: { pane_id: string } }>;
  close(paneId: string, reason: string): Promise<void>;
  /** Closes the open panes stamped with the task, except owner-opened ones; returns their ids. */
  closeForTask?(taskId: string, reason: string): Promise<string[]>;
  /** R68: the open panes (the controller's list) and one pane's stamp and turn, to find the panes a mission opened. */
  list?(): Array<{ pane_id: string }>;
  get?(paneId: string): { ev?: { agentId?: string; sessionId?: string; stamp?: Record<string, string> } } | undefined;
  /** True while the pane is still open (a reused pane may have been closed by the owner or exited). */
  isOpen?(paneId: string): boolean;
  /** The action the owner refused in this task (one Deny covers the task), or undefined. */
  ownerDenied?(taskId: string): string | undefined;
  /** Spec 012: wireTrustMinion installs the trust-mode gate here. */
  setModeGate?(gate: import("../../pane/src/index.ts").ModeGate | null): void;
}

/**
 * Mission AppHost on the A10 controller: a web task opens a pane on its origin for the task's agent. A task reuses its pane
 * for the same app (one pane per task and origin). R68: a task's end closes nothing; only close(pane) (one task's panes) and
 * closeMission (the owner's clean-up step: every pane THIS mission opened here) close panes. Owner-opened panes (stamp source
 * owner_open_app) and panes open before the run (never stamped with this mission) are never closed here.
 */
export function paneAppHost(panes: PaneOpener): AppHost {
  const byTask = new Map<string, Map<string, string>>(); // task_id -> origin -> pane_id
  const taskOf = new Map<string, string>(); // pane_id -> task_id
  const byMission = new Map<string, Set<string>>(); // mission_id -> the panes this host opened for it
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
      const mine = byMission.get(p.mission_id) ?? new Set<string>();
      mine.add(id);
      byMission.set(p.mission_id, mine);
      return { pane_id: id };
    },
    async closeMission({ mission_id, sessions }) {
      const ids = new Set<string>(byMission.get(mission_id) ?? []);
      for (const info of panes.list?.() ?? []) {
        const ev = panes.get?.(info.pane_id)?.ev;
        const stamp = ev?.stamp ?? {};
        if (stamp.source === "owner_open_app" || stamp.opened_by) continue; // the owner's own app stays
        if (stamp.mission_id === mission_id) ids.add(info.pane_id);
        // a pane an agent opened itself (pane_open) in a turn of this mission carries no stamp but the turn's session
        else if (!stamp.mission_id && ev?.sessionId && sessions.some((s) => s.agent === ev.agentId && s.session_id === ev.sessionId)) ids.add(info.pane_id);
      }
      const closed: string[] = [];
      for (const id of ids) {
        if (panes.isOpen && !panes.isOpen(id)) continue;
        await panes.close(id, "mission_cleanup");
        closed.push(id);
      }
      byMission.delete(mission_id);
      return closed;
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
  /** This machine's name for the Learn API approval card (default: the OS host name). */
  machine?: () => string;
  /** How often the node looks whether the node's / fleet's Stop is on, to end Learn API sessions (ms; default 2000). */
  stopPollMs?: number;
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

/**
 * Attached browser tabs join the node's selected mission (card t_88ec307b): the one the owner picked on the Operation
 * page (POST /mission/api/selected), else the mission the runner has running here (a minion), else the flow's current
 * mission (the latest one, overlord). A change re-stamps the tabs (audit row "tab moved to mission <name>"), and the
 * mission's agent is resolved through the runner so pane_list shows it only the tabs of its own mission.
 */
export function bindBrowserTabMission(
  service: import("../../mission/src/browserext/index.ts").BrowserExtService,
  missions: MissionsHandle | void,
  onError?: (err: unknown) => void,
): () => void {
  type M = { id: string; name: string };
  let explicit: M | null | undefined; // undefined: nobody picked yet; null: the owner chose no mission
  let current: M | null = null;
  let stopped = false;
  const web = missions ? missions.web : undefined;
  const runner = missions ? missions.runner : undefined;
  const nameOf = (m: { mission_id: string; name?: string; text?: string }): string => m.name?.trim() || (m.text ?? "").trim().slice(0, 60) || m.mission_id;
  const desired = async (): Promise<M | null> => {
    if (explicit !== undefined) return explicit;
    const running = runner?.currentMission();
    if (running) return running;
    const list = (await web?.listMissions?.()) ?? [];
    const last = list[list.length - 1];
    return last ? { id: last.mission_id, name: nameOf(last) } : null;
  };
  const sync = async (): Promise<void> => {
    try {
      const next = await desired();
      if (stopped || (next?.id ?? "") === (current?.id ?? "") && (next?.name ?? "") === (current?.name ?? "")) return;
      current = next;
      await service.setMission(next);
    } catch (err) {
      onError?.(err);
    }
  };
  service.bindMission({ selected: () => current, ...(runner ? { ofAgent: (a: string) => runner.missionOfAgent(a) } : {}) });
  if (web) {
    (web as { selection?: unknown }).selection = {
      get: () => current,
      select: async (id: string | null) => {
        if (id === null) explicit = null;
        else {
          const list = (await web.listMissions?.()) ?? [];
          const m = list.find((x) => x.mission_id === id);
          explicit = m ? { id, name: nameOf(m) } : { id, name: id };
        }
        await sync();
      },
    };
  }
  void sync();
  const timer = setInterval(() => void sync(), 3000);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * B1 (card t_824855c4): on start, (1) the node's shared skills folder <state>/skills is exported to the agents
 * (SHARED_SKILLS_ENV, read by the skills store) and filled with the starter skills once; (2) agent profiles that
 * still have the old toolsets are upgraded, audited in the ledger. Never throws: a failure goes to onError.
 */
export async function prepareSkillsHome(opts: Pick<ServicesOptions, "core" | "configDir" | "stateDir" | "onError"> & { agentHomesDir?: string }): Promise<void> {
  const onError = opts.onError ?? (() => {});
  if (opts.stateDir) {
    try {
      const dir = sharedSkillsDir(opts.stateDir);
      process.env[SHARED_SKILLS_ENV] = dir;
      installStarterSkills(dir);
      const homes = opts.agentHomesDir ?? (process.env.TRELLIS_AGENT_HOMES?.trim() || "/var/lib/trellis/agents");
      syncSharedSkills(dir, homes);
      startSkillsSync(dir, homes, onError); // D9: agent-saved skills spread within ~30 s
    } catch (err) {
      onError(err);
    }
  }
  if (opts.configDir) {
    try {
      await upgradeOldToolsets(opts.configDir, async (changes) => {
        if (!opts.core) return;
        await opts.core.ledgerAppend(
          changes.map((c) => ({
            kind: "scope_change" as const,
            agent_id: c.agent,
            sensitivity: "internal" as const,
            payload: { what: "agent_toolsets_upgrade", agent: c.agent, from: c.from, to: c.to, at: new Date().toISOString() },
          })),
        );
      });
    } catch (err) {
      onError(err);
    }
  }
}

export async function startServices(opts: ServicesOptions): Promise<ServicesHandle> {
  await prepareSkillsHome(opts);
  try {
    prepareMcpHome(opts.configDir, opts.onError ?? (() => {})); // R24 C1: one message per skipped MCP server, never a secret
  } catch (err) {
    (opts.onError ?? (() => {}))(err);
  }
  if (opts.stateDir) {
    try {
      prepareRulesHome(opts.stateDir); // R31: <state>/rules.md with the default rules, first start only
    } catch (err) {
      (opts.onError ?? (() => {}))(err);
    }
  }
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
  const runTurn = overlordRunTurn(lazy, opts.plannerAgent, (msg) => opts.onError?.(new Error(msg)));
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
  const unbindTabs = opts.browserExt ? bindBrowserTabMission(opts.browserExt.service, missions, opts.onError) : () => {};
  // R72 (Apprentice mode): "Watch me" learning. Its routes answer first, then the browser extension's.
  const invoke = opts.core ? (opts.core as unknown as { invoke?: (m: string, p: Record<string, unknown>, o: Record<string, unknown>) => Promise<unknown> }) : null;
  // The node's / fleet's Stop (core stop.status: local or fleet) ends every Learn API session within one poll.
  const stopFns = new Set<() => void>();
  let stopTimer: ReturnType<typeof setInterval> | null = null;
  const onLearnStop = (fn: () => void): (() => void) => {
    stopFns.add(fn);
    if (!stopTimer && invoke?.invoke) {
      stopTimer = setInterval(() => {
        void invoke
          .invoke!("stop.status", {}, { timeoutMs: 2000 })
          .then((st) => {
            const s = st as { local?: unknown; fleet?: unknown } | null;
            if (s?.local === true || s?.fleet === true) for (const f of stopFns) f();
          })
          .catch(() => {});
      }, opts.stopPollMs ?? 2000);
      stopTimer.unref?.();
    }
    return () => {
      stopFns.delete(fn);
      if (stopFns.size === 0 && stopTimer) {
        clearInterval(stopTimer);
        stopTimer = null;
      }
    };
  };
  const learn = createLearnWiring({
    controller: opts.paneController as unknown as LearnPaneController | null,
    stateDir: opts.stateDir,
    machine: opts.machine ?? (() => os.hostname()),
    onStop: onLearnStop,
    // the raw masked capture goes to the core blob store (blob.put takes 4 MiB a call; a bigger capture falls back to a 0600 file)
    ...(invoke?.invoke
      ? {
          blobPut: async (bytes: Uint8Array, contentType: string): Promise<string> => {
            if (bytes.length > 4 * 1024 * 1024) throw new Error("capture is larger than one blob.put");
            const r = (await invoke.invoke!("blob.put", { content_type: contentType, encoding: "base64", data: Buffer.from(bytes).toString("base64") }, { timeoutMs: 15_000 })) as { sha256?: string } | null;
            if (!r?.sha256) throw new Error("blob.put returned no hash");
            return r.sha256;
          },
        }
      : {}),
    append: async (events) => {
      if (opts.core) await opts.core.ledgerAppend(events as never);
    },
  });
  const ext = learn || opts.browserExt?.http
    ? {
        handle: async (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): Promise<boolean> =>
          (learn ? await learn.http.handle(req, res) : false) || (opts.browserExt?.http ? await opts.browserExt.http.handle(req, res) : false),
      }
    : null;
  mountMissionHttp(opts.canvas, missions, ext);

  return {
    fleet,
    missions,
    handlers: { ...(fleet ? fleet.handlers : {}), ...(missions ? missions.handlers : {}) },
    busHandlers: { ...(opts.chatApprovals ? execApprovalBusHandlers(opts.chatApprovals) : {}), ...(fleet && fleet.busHandlers ? fleet.busHandlers : {}) },
    async close() {
      unbindTabs();
      await learn?.api.stopAll("node_stop").catch(() => 0);
      learn?.close();
      await fleet?.close();
      await missions?.close();
      if (turns) await (await turns.catch(() => null))?.close();
    },
  };
}

export { createAuxTurns };
