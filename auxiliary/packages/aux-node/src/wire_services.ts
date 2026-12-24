// Starts the fleet and mission services of a real node with every handle used (it replaces the
// discarded `await startFleet(serviceCtx)` in main.ts). Specification references:
// - specs/009-missions/tasks.md O9d hook (startFleet / startMissions), spec.md flow: create -> overlord plans ->
//   owner reviews -> start -> tasks dispatched to minions
// - docs/spec/03-architecture.md A8 (minion task intake), A9 (overlord dispatch)
//
// Wiring done here:
//   overlord  runTurn (local agent over the aux socket) -> fleet handle.plan and the mission goal judge;
//             web.createMission starts the planning turn (missions.ts); the dispatch tick runs inside startFleet;
//             /mission/ routes are mounted on the canvas server.
//   minion    AgentsPort (local agents over the aux socket) -> TaskRunner task turns; the mission runner gets
//             the A10 pane controller as its AppHost (a web pane on the task's origin) and missionAgentPort (each tool
//             call is a task.progress step), and its agents/sender/storeResult wrap the TaskRunner (fleet.ts), so the
//             missions service starts first.
// handlers (fleet.tasks.*, mission.*, plan tools) are served on the aux API through AuxApiServerOptions.extraHandlers
// (api.ts), passed from main.ts.

import os from "node:os";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { CoreError, type CoreClient } from "@trellis/aux-sdk";
import { nodeBackground, startBackground } from "./background.ts";
import type { BackgroundGate } from "./background_gate.ts";
import { SHARED_SKILLS_ENV } from "@trellis/skills";
import { randomUUID } from "node:crypto";
import { FleetMemoryStore } from "../../fleet/src/fleetmem/store.ts";
import { createChanges, type ChangesService } from "../../fleet/src/changes/decide.ts";
import { buildDiff } from "../../fleet/src/minion/change.ts";
import { installStarterSkills, syncSharedSkills, sharedSkillsDir, startSkillsSync, upgradeOldToolsets } from "./skills_home.ts";
import { loadAuxToml, type AuxToml } from "./config.ts";
import { nodePaneAgent, startFleet, type FleetCorePort, type FleetHandle, type Handler } from "./fleet.ts";
import { mountMissionHttp, nodeFindingPane, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { assistControlFromTurns } from "../../mission/src/assist/control.ts";
import { agentControlOf, createAuxTurns, minionAgentsPort, missionAgentPort, overlordRunTurn, type AuxTurns } from "./wire_turns.ts";
import type { AppHost } from "../../mission/src/runner/index.ts";
import type { SessionRef, TabHolds } from "../../mission/src/browserext/holds.ts";
import { NOT_WINDOWS_MESSAGE, DESKTOP_PANE_PREFIX, startDesktopApp, type OpenAppDesktop } from "../../mission/src/openapp/minion.ts";
import { prepareRulesHome } from "./rules_home.ts";
import { OwnerProfile } from "./owner_profile.ts";
import { execApprovalBusHandlers } from "./agent_control.ts";
import { fleetWorkBusHandlers } from "./wire_ui_overlord.ts";
import { prepareMcpHome } from "./mcp_home.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";
import { nodeDesktop } from "./panes.ts";
import { bindLearnOps } from "../../mission/src/learn/ops_wire.ts";
import type { LearnOpsPorts } from "../../mission/src/learn/ops_review.ts";
import { spendReportHandler } from "./spend.ts";

/** The slice of the A10 pane controller a mission task needs (panes.ts PaneController). */
export interface PaneOpener {
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string> }): Promise<{ pane: { pane_id: string } }>;
  close(paneId: string, reason: string): Promise<void>;
  /** Closes the open panes stamped with the task, except owner-opened ones; returns their ids. */
  closeForTask?(taskId: string, reason: string): Promise<string[]>;
  /** The open panes (the controller's list) and one pane's stamp and turn, to find the panes a mission opened. */
  list?(): Array<{ pane_id: string; app?: string; url?: string }>;
  get?(paneId: string): { ev?: { agentId?: string; sessionId?: string; stamp?: Record<string, string> } } | undefined;
  /** True while the pane is still open (a reused pane may have been closed by the owner or exited). */
  isOpen?(paneId: string): boolean;
  /** The action the owner refused in this task (one Deny covers the task), or undefined. */
  ownerDenied?(taskId: string): string | undefined;
  /** Spec 012: wireTrustMinion installs the trust-mode gate here. */
  setModeGate?(gate: import("../../pane/src/index.ts").ModeGate | null): void;
}

/**
 * Mission AppHost on the A10 controller: a web task opens a pane on its origin for the task's agent. ONE pane per
 * app per mission on this machine: a later task of the mission reuses the pane an earlier one opened (the same origin, still
 * open). a task's end closes nothing; only close(pane) (one task's panes) and closeMission (the owner's clean-up step, or the
 * mission ending: every pane THIS mission opened here) close panes. Owner-opened panes (stamp source owner_open_app), attached
 * extension tabs and panes open before the run (never stamped with this mission) are never reused or closed here.
 */
const isDesktopPaneId = (id: string): boolean => id.startsWith(DESKTOP_PANE_PREFIX);
/** A tab of the owner's own browser (the add-on names its panes x-<tab>-<session>): never closed here, even while the add-on reconnects. */
const isOwnerTabId = (id: string): boolean => /^x-\d+-/.test(id);

/** An attached tab as the add-on's service lists it. */
export interface AttachedTab {
  pane_id: string;
  app: string;
  url: string;
  title: string;
}

/** The desktop the app host starts and finds apps on (the node's own desktop, panes.ts nodeDesktop). */
export interface PaneAppHostDesktop extends OpenAppDesktop {
  /** The windows Open app started and that are still open (NodeDesktop.panes). */
  panes?(): Promise<Array<{ pane_id: string; app: string; window_query?: { name: string; process?: string } }>>;
  /** The same rows as of the last look, at once (NodeDesktop.known). */
  known?(): Array<{ pane_id: string }>;
}

export interface PaneAppHostOptions {
  /** This node's desktop: absent or null on a node that is not Windows (a desktop step then says so plainly). */
  desktop?: () => PaneAppHostDesktop | null | undefined;
  /** The tabs the owner attached from their own browser (the add-on service's list); a web step of one of these apps uses the tab. */
  attachedTabs?: () => AttachedTab[];
  /** The node's pane holds (one session per tab: add-on service .holds); absent = no holds (as before). */
  holds?: TabHolds;
  /** Opens a new tab of the app in the owner's browser through the add-on (BrowserExtWiring.openTab) when every attached tab of it is another session's. */
  openTab?: (url: string) => Promise<{ pane_id: string }>;
}

/** How long a mission's own new tab waits for the add-on (it is connected: its other tab of the app is listed). */
const OWN_TAB_WAIT_MS = 8_000;

export function paneAppHost(panes: PaneOpener, opts: PaneAppHostOptions = {}): AppHost {
  const attachedUsed = new Map<string, Set<string>>(); // mission_id -> the owner's attached tabs its steps use (never closed here)
  const desktopOf = new Map<string, Map<string, string>>(); // mission_id -> desktop app key -> pane_id (one window per app per mission)
  const desktopHint = new Map<string, { name: string; process?: string }>(); // desktop pane_id -> its window
  const attachedTabs = (): AttachedTab[] => {
    try {
      return opts.attachedTabs?.() ?? [];
    } catch {
      return [];
    }
  };
  const isAttached = (id: string): boolean => [...attachedUsed.values()].some((s) => s.has(id));
  const byTask = new Map<string, Map<string, string>>(); // task_id -> origin -> pane_id
  const taskOf = new Map<string, string>(); // pane_id -> task_id
  const byMission = new Map<string, Set<string>>(); // mission_id -> the panes this host opened for it
  const originOfPane = new Map<string, string>(); // pane_id -> the origin it was opened on
  const originOf = (url: string): string => {
    try {
      return new URL(url).origin;
    } catch {
      return url;
    }
  };
  const stillOpen = (id: string): boolean => {
    if (isDesktopPaneId(id)) {
      const known = opts.desktop?.()?.known; // the windows as of the last look; a desktop that cannot say keeps the window "open"
      return !known || known.call(opts.desktop!()).some((r) => r.pane_id === id);
    }
    return isAttached(id) ? attachedTabs().some((t) => t.pane_id === id) : !panes.isOpen || panes.isOpen(id);
  };
  /**
   * A desktop step. ONE window per app per mission on this machine: the same app of the mission is reused; an app window the
   * machine already shows (started by Open app) is found by its name before a new one is started. A machine without desktop support
   * (not Windows) says so in plain words. Kheira cannot close desktop windows yet, so the clean-up leaves them (and says so in the plan doc).
   */
  const openDesktop = async (p: Parameters<AppHost["open"]>[0]): Promise<Awaited<ReturnType<AppHost["open"]>>> => {
    const d = opts.desktop?.();
    const name = (p.command ?? "").trim();
    if (!d?.launch) throw Object.assign(new Error(NOT_WINDOWS_MESSAGE), { code: "E_NOT_SUPPORTED" });
    if (!name) throw Object.assign(new Error("Say which desktop app to start, for example notepad."), { code: "E_BAD_REQUEST" });
    const key = name.toLowerCase().replace(/\s+/g, " ");
    let mine = desktopOf.get(p.mission_id);
    const have = mine?.get(key);
    if (have && stillOpen(have)) return { pane_id: have, ...(desktopHint.get(have) ? { window_query: desktopHint.get(have)! } : {}) };
    // a window of this app the machine already shows (Open app started it): use it instead of a second one
    const rows = (await d.panes?.().catch(() => [])) ?? [];
    const others = new Set([...desktopOf].filter(([m]) => m !== p.mission_id).flatMap(([, m]) => [...m.values()])); // another mission's window is not shared
    const found = rows.find((r) => r.app.toLowerCase() === `desktop:${key}` && !others.has(r.pane_id));
    let pane_id: string;
    let window_query: { name: string; process?: string } | undefined;
    if (found) {
      pane_id = found.pane_id;
      window_query = found.window_query;
    } else {
      const r = await startDesktopApp(d, name);
      pane_id = r.pane_id;
      window_query = r.window_query;
    }
    if (!mine) desktopOf.set(p.mission_id, (mine = new Map()));
    mine.set(key, pane_id);
    if (window_query) desktopHint.set(pane_id, window_query);
    return { pane_id, ...(window_query ? { window_query } : {}) };
  };
  /** The panes THIS mission has here: the ones this host opened, the ones stamped with it, and the ones its agents opened in `sessions` (not the owner's). */
  const missionPanes = (mission_id: string, sessions: Array<{ agent: string; session_id: string }>): Map<string, string> => {
    const ids = new Map<string, string>(); // pane_id -> app (origin)
    for (const id of byMission.get(mission_id) ?? []) ids.set(id, originOfPane.get(id) ?? "");
    for (const info of panes.list?.() ?? []) {
      const ev = panes.get?.(info.pane_id)?.ev;
      const stamp = ev?.stamp ?? {};
      if (stamp.source === "owner_open_app" || stamp.opened_by) continue; // the owner's own app stays
      const app = info.app ?? (info.url ? originOf(info.url) : "");
      if (stamp.mission_id === mission_id) ids.set(info.pane_id, ids.get(info.pane_id) || app);
      // a pane an agent opened itself (pane_open) in a turn of this mission carries no stamp but the turn's session
      else if (!stamp.mission_id && ev?.sessionId && sessions.some((s) => s.agent === ev.agentId && s.session_id === ev.sessionId)) ids.set(info.pane_id, ids.get(info.pane_id) || app);
    }
    return ids;
  };
  const tabOf = (origin: string): AttachedTab | undefined => attachedTabs().find((t) => originOf(t.url) === origin || originOf(t.app) === origin);
  const missionSession = (mission_id: string): SessionRef => ({ kind: "mission", id: mission_id });
  /** Holds the pane for the mission; false when another live session holds it. */
  const take = (pane_id: string, mission_id: string): boolean => !opts.holds || opts.holds.claim(pane_id, missionSession(mission_id)).ok;
  return {
    async open(p) {
      if (p.source === "desktop") return openDesktop(p);
      if (p.source !== "web" || !p.url) throw new Error(`no ${p.source} app host on this node`);
      const origin = originOf(p.url);
      const useTab = (pane_id: string): { pane_id: string; attached: true } => {
        const set = attachedUsed.get(p.mission_id) ?? new Set<string>();
        set.add(pane_id);
        attachedUsed.set(p.mission_id, set);
        return { pane_id, attached: true };
      };
      // The owner attached a tab of this app in the add-on: the step uses it (it is theirs: never copied, never closed here).
      // Only a tab no other live session holds (another mission, a chat session, an exploring run): one session per tab.
      const tabs = attachedTabs().filter((t) => originOf(t.url) === origin || originOf(t.app) === origin);
      const free = tabs.find((t) => take(t.pane_id, p.mission_id));
      if (free) return useTab(free.pane_id);
      if (tabs.length > 0 && opts.openTab) {
        // Every tab of this app is another session's: the mission opens its own new tab of it in the owner's browser (add-on)
        try {
          const v = await opts.openTab(p.url);
          if (v?.pane_id) {
            take(v.pane_id, p.mission_id);
            return useTab(v.pane_id);
          }
        } catch {
          // the add-on could not open one: a Kheira pane of the app below (never the other session's tab)
        }
      }
      const known = byTask.get(p.task_id)?.get(origin);
      if (known && stillOpen(known) && take(known, p.mission_id)) return { pane_id: known };
      // Another task of the same mission already has this app open here: use its pane
      for (const id of byMission.get(p.mission_id) ?? []) {
        if (originOfPane.get(id) === origin && stillOpen(id) && take(id, p.mission_id)) {
          let m = byTask.get(p.task_id);
          if (!m) byTask.set(p.task_id, (m = new Map()));
          m.set(origin, id);
          return { pane_id: id };
        }
      }
      // Every pane_action on this canvas carries the mission and task (decision 9).
      const opened = await panes.open({ agentId: p.agentId, sessionId: p.sessionId, url: p.url, stamp: { mission_id: p.mission_id, task_id: p.task_id } });
      const id = opened.pane.pane_id;
      let m = byTask.get(p.task_id);
      if (!m) byTask.set(p.task_id, (m = new Map()));
      m.set(origin, id);
      taskOf.set(id, p.task_id);
      originOfPane.set(id, origin);
      const mine = byMission.get(p.mission_id) ?? new Set<string>();
      mine.add(id);
      byMission.set(p.mission_id, mine);
      take(id, p.mission_id);
      return { pane_id: id };
    },
    isOpen: (pane_id) => stillOpen(pane_id),
    hold: ({ pane_id, mission_id }) => take(pane_id, mission_id),
    release: ({ mission_id }) => void opts.holds?.releaseSession(missionSession(mission_id)),
    attachedTab: (url) => tabOf(originOf(url))?.pane_id,
    openPanes({ mission_id, sessions }) {
      const tabs: Array<{ pane_id: string; app: string }> = [];
      for (const id of attachedUsed.get(mission_id) ?? []) {
        const t = attachedTabs().find((x) => x.pane_id === id);
        if (t) tabs.push({ pane_id: id, app: originOf(t.url) });
      }
      // A pane of an app whose owner's tab the mission uses is not offered to the agent (it is hidden from the owner): the tab is
      const tabApps = new Set(tabs.map((t) => t.app));
      const mine = [...missionPanes(mission_id, sessions)].filter(([id, app]) => stillOpen(id) && !tabApps.has(originOf(app))).map(([pane_id, app]) => ({ pane_id, app }));
      mine.push(...tabs);
      for (const [key, id] of desktopOf.get(mission_id) ?? []) if (stillOpen(id)) mine.push({ pane_id: id, app: `desktop:${key}` });
      return mine;
    },
    async closeMission({ mission_id, sessions }) {
      const ids = missionPanes(mission_id, sessions);
      const closed: string[] = [];
      for (const id of ids.keys()) {
        if (!stillOpen(id)) continue;
        if (isDesktopPaneId(id) || isOwnerTabId(id) || isAttached(id) || attachedTabs().some((t) => t.pane_id === id)) continue; // R113l: the owner's tab and a desktop window stay
        await panes.close(id, "mission_cleanup");
        closed.push(id);
      }
      for (const id of byMission.get(mission_id) ?? []) {
        originOfPane.delete(id);
        const task = taskOf.get(id);
        if (task) byTask.get(task)?.clear();
      }
      byMission.delete(mission_id);
      return closed;
    },
    async close(pane_id) {
      if (isAttached(pane_id) || isOwnerTabId(pane_id) || isDesktopPaneId(pane_id)) return; // R113l: the owner's tab, and a desktop window Kheira cannot close yet, stay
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
  auxToml?: AuxToml;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** Minion: the A10 pane controller (panes.controller); mission tasks open their app on it. */
  paneController?: PaneOpener | null;
  /** This node's Windows desktop for Open app (default: the one the pane service set, panes.ts nodeDesktop). Tests pass a fake. */
  desktop?: () => import("../../mission/src/openapp/minion.ts").OpenAppDesktop | null | undefined;
  /** Overlord: the approvals Agent Chat lists with Approve / Deny (agent_control.ts). */
  chatApprovals?: import("../../mission/src/assist/index.ts").ChatApprovals;
  /** Overlord: owner turns (agent_control.ts), so helper turns wrap native pane actions as the owner's and report them back. */
  ownerTurns?: Pick<import("../../pane/src/index.ts").OwnerTurns, "begin">;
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
  /** The T1 change-proposal path for the ops the owner kept (default: this node's change.propose bus method; on the overlord its own change intake, the same gate and review). */
  proposeChange?: LearnOpsPorts["propose"];
  /** No waiting between the one check replay of each op. */
  learnSleep?: (ms: number) => Promise<void>;
}

export interface ServicesHandle {
  fleet: FleetHandle | void;
  missions: MissionsHandle | void;
  /** Every handler the services offer (fleet.tasks.*, mission.*, plan and finding tools). */
  handlers: Record<string, Handler>;
  /** The Learn API review (candidate ops, Keep / Drop / Rename, Save); null on a node without a pane controller. */
  learnOps: import("../../mission/src/learn/ops_wire.ts").LearnOpsWiring | null;
  /** Agent bus methods the services offer (change.propose on a minion); main.ts hands them to the agent manager. */
  busHandlers: Record<string, (agent: string, params: unknown) => Promise<unknown>>;
  close(): Promise<void>;
}

/**
 * Attached browser tabs join the node's mission: the mission the runner has running here while a step
 * runs (the running step wins over an older pick on the page), else the one the owner picked on the Operation page
 * (POST /mission/api/selected), else the flow's current mission (the latest one, overlord). A change re-stamps the tabs
 * (audit row "tab moved to mission <name>"), and the mission's agent is resolved through the runner so pane_list shows it
 * only the tabs of its own mission. The page pick still decides what the owner views: selection.get() answers it (Agent
 * Chat's mission, the canvas slot an agent's pane goes to), not the running step's mission.
 */
export function bindBrowserTabMission(
  service: import("../../mission/src/browserext/index.ts").BrowserExtService,
  missions: MissionsHandle | void,
  onError?: (err: unknown) => void,
): (() => void) & { stepStarted(m: { id: string; name: string }): Promise<void> } {
  type M = { id: string; name: string };
  let explicit: M | null | undefined; // undefined: nobody picked yet; null: the owner chose no mission
  let current: M | null = null;
  let stopped = false;
  const web = missions ? missions.web : undefined;
  const runner = missions ? missions.runner : undefined;
  const nameOf = (m: { mission_id: string; name?: string; text?: string }): string => m.name?.trim() || (m.text ?? "").trim().slice(0, 60) || m.mission_id;
  const desired = async (): Promise<M | null> => {
    // A running step's mission first: its agent must meet the owner's attached tab even when the page shows an older mission
    const running = runner?.currentMission();
    if (running) return running;
    if (explicit !== undefined) return explicit;
    const list = (await web?.listMissions?.()) ?? [];
    const last = list[list.length - 1];
    return last ? { id: last.mission_id, name: nameOf(last) } : null;
  };
  // `byOwner` = the owner's own pick on the page (select): it moves even a tab another session holds (the owner may always); the
  // timer's and a step's moves never take a tab from another live session (service.setMission skips it)
  const sync = async (byOwner = false): Promise<void> => {
    try {
      const next = await desired();
      if (stopped || (next?.id ?? "") === (current?.id ?? "") && (next?.name ?? "") === (current?.name ?? "")) return;
      current = next;
      await service.setMission(next, { byOwner: byOwner && !runner?.currentMission() });
    } catch (err) {
      onError?.(err);
    }
  };
  service.bindMission({ selected: () => current, ...(runner ? { ofAgent: (a: string) => runner.missionOfAgent(a) } : {}) });
  // A mission holds its tabs while it is live here (a task of it is here), and lets go when it ended; else a stale time decides
  const holds = (service as { holds?: TabHolds }).holds;
  if (holds && runner && typeof (runner as { missionLive?: unknown }).missionLive === "function") holds.setLiveness((s) => (s.kind === "mission" ? runner!.missionLive(s.id) : undefined));
  if (web) {
    (web as { selection?: unknown }).selection = {
      get: () => (explicit !== undefined ? explicit : current), // R139: the owner's pick, even while a step holds the tabs
      select: async (id: string | null) => {
        if (id === null) explicit = null;
        else {
          const list = (await web.listMissions?.()) ?? [];
          const m = list.find((x) => x.mission_id === id);
          explicit = m ? { id, name: nameOf(m) } : { id, name: id };
        }
        await sync(true);
      },
    };
  }
  void sync();
  const timer = setInterval(() => void sync(), 3000);
  timer.unref?.();
  // A step of mission `m` starts its turn here: the tabs join it NOW (the runner awaits this before the first agent turn or pane
  // action), not on the next 3 s sync. also when the owner picked another mission on the page: the step wins while it runs
  // (desired() puts runner.currentMission() first), and the next sync after the step brings the tabs back to the page pick.
  const stepStarted = async (m: { id: string; name: string }): Promise<void> => {
    if (stopped) return;
    holds?.setLabel({ kind: "mission", id: m.id }, m.name); // R180: the canvas labels the mission's tab with its name
    try {
      if ((current?.id ?? "") === m.id) return;
      current = m;
      await service.setMission(m);
    } catch (err) {
      onError?.(err);
    }
  };
  return Object.assign(
    () => {
      stopped = true;
      clearInterval(timer);
    },
    { stepStarted },
  );
}

/**
 * On start, (1) the node's shared skills folder <state>/skills is exported to the agents
 * (SHARED_SKILLS_ENV, read by the skills store) and filled with the starter skills once; (2) agent profiles that
 * still have the old toolsets are upgraded, audited in the ledger. Never throws: a failure goes to onError.
 */
export async function prepareSkillsHome(opts: Pick<ServicesOptions, "core" | "configDir" | "stateDir" | "onError"> & { agentHomesDir?: string; ownerProfile?: OwnerProfile | null }): Promise<void> {
  const onError = opts.onError ?? (() => {});
  if (opts.stateDir) {
    try {
      const dir = sharedSkillsDir(opts.stateDir);
      process.env[SHARED_SKILLS_ENV] = dir;
      installStarterSkills(dir);
      const homes = opts.agentHomesDir ?? (process.env.TRELLIS_AGENT_HOMES?.trim() || "/var/lib/trellis/agents");
      syncSharedSkills(dir, homes);
      // agent-saved skills spread within ~30 s; the owner profile mirror rides the same timer (and runs once on start)
      const profile = opts.ownerProfile;
      const mirror = profile ? () => void profile.mirror().catch(onError) : undefined;
      mirror?.();
      startSkillsSync(dir, homes, onError, undefined, mirror);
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

/** Where the agent homes are (TRELLIS_AGENT_HOMES, else the Linux default; memory.ts defaultAgentHome uses the same). */
function agentHomesDir(): string {
  const env = process.env.TRELLIS_AGENT_HOMES?.trim();
  if (env) return env;
  if (process.platform === "win32") return path.join(process.env.ProgramData?.trim() || "C:\\ProgramData", "Trellis", "agents");
  return "/var/lib/trellis/agents";
}

/**
 * The machine's one owner profile (<state>/owner/USER.md) behind bus
 * owner.profile (an agent's `notes user` op) and owner.migrate (the migrate_profile background job). Writes are ledgered as
 * memory_write through the core; the merge waits while any agent has a turn running (the machine gate's inUse).
 */
export function ownerProfileFor(opts: Pick<ServicesOptions, "core" | "stateDir" | "onError"> & { agentHomesDir?: string }): OwnerProfile | null {
  if (!opts.stateDir) return null;
  const core = opts.core;
  return new OwnerProfile({
    stateDir: opts.stateDir,
    homesDir: opts.agentHomesDir ?? agentHomesDir(),
    append: async (events) => {
      if (!core) throw new CoreError({ code: "E_UNAVAILABLE", message: "owner profile: no core to record the change", retryable: true });
      await core.ledgerAppend(events as never);
    },
    inUse: (agent) => nodeBackground().gate.inUse(`agent:${agent}`),
    ...(opts.onError ? { onError: opts.onError } : {}),
  });
}

/**
 * What the skill trials and the arrival test wait for: a mission step on this
 * node, or the machine gate (any agent's turn, the 60 s after work, machine load, or a background job holding the slot).
 */
export function skillRunnersBusy(missionBusy: () => boolean, gate: Pick<BackgroundGate, "runnersBusy">): () => boolean {
  return () => missionBusy() || gate.runnersBusy();
}

/** bg.next / bg.done for the background agent, served by this node's queue (background.ts); refused before it exists. */
export function backgroundBusHandlers(): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
  const call = (method: "bg.next" | "bg.done") => async (agent: string, params: unknown): Promise<unknown> => {
    const svc = nodeBackground().service;
    if (!svc) throw new CoreError({ code: "E_UNAVAILABLE", message: "the background queue is not ready on this node", retryable: true });
    return svc.busHandlers()[method]!(agent, params);
  };
  return { "bg.next": call("bg.next"), "bg.done": call("bg.done") };
}

export async function startServices(opts: ServicesOptions): Promise<ServicesHandle> {
  const ownerProfile = ownerProfileFor(opts); // C8
  await prepareSkillsHome({ ...opts, ownerProfile });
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
  const lazy: Pick<AuxTurns, "turn" | "cancel" | "listAgents" | "steer" | "btw"> = {
    btw: async (a, s, t) => (await getTurns()).btw(a, s, t),
    turn: async (a, t, o) => (await getTurns()).turn(a, t, o),
    cancel: async (a, s) => (await getTurns()).cancel(a, s),
    listAgents: async () => (await getTurns()).listAgents(),
    steer: async (a, s, t, by) => (await getTurns()).steer(a, s, t, by),
  };
  const runTurn = overlordRunTurn(lazy, opts.plannerAgent, (msg) => opts.onError?.(new Error(msg)));
  const auxToml = opts.auxToml ?? loadAuxToml(opts.configDir);
  const base = { core: opts.core, configDir: opts.configDir, auxToml, stateDir: opts.stateDir, onError: opts.onError };

  const nodePane = nodeFindingPane(opts.paneController as never, opts.desktop ?? nodeDesktop);
  // Bound below once the tab binding exists (the runner is made inside startMissions)
  const tabSteps: { started?: (m: { id: string; name: string }) => Promise<void> } = {};
  const missions = await startMissions({
    ...base,
    runTurn,
    onStepStart: (m) => tabSteps.started?.(m),
    // Agent Chat's /stop, /steer and /btw reach the live assist agent (profile overlord-assist) through the aux socket
    assistControl: assistControlFromTurns(agentControlOf(lazy), "overlord-assist"),
    missionsCore: opts.missionsCore,
    pollMs: opts.pollMs,
    missionAgent: missionAgentPort(lazy, opts.paneController?.ownerDenied ? { ownerDenied: (t) => opts.paneController!.ownerDenied!(t) } : {}),
    ...(opts.paneController ? { appHost: paneAppHost(opts.paneController, { desktop: () => (opts.desktop ?? nodeDesktop)() as never, ...(opts.browserExt ? { attachedTabs: () => opts.browserExt!.service.list(), holds: opts.browserExt.service.holds, openTab: (url: string) => opts.browserExt!.openTab(url, { waitMs: OWN_TAB_WAIT_MS }) } : {}) }), localPanes: opts.paneController } : {}),
    localDesktop: opts.desktop ?? nodeDesktop,
    // The pane source (frames for a watch step's pictures and for findings' evidence) of this node's own panes and desktop
    ...(nodePane ? { pane: nodePane } : {}),
    ...(opts.chatApprovals ? { chatApprovals: opts.chatApprovals } : {}),
    ...(opts.ownerTurns ? { ownerTurns: opts.ownerTurns } : {}),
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
  // The machine gate is closed while a mission step runs here (design 6.3)
  const bg = nodeBackground(auxToml);
  const missionBusy = (): boolean => Boolean(missions && missions.runner?.currentMission());
  const unbusyMission = bg.gate.addBusy("mission", missionBusy);
  const tabBinding = opts.browserExt ? bindBrowserTabMission(opts.browserExt.service, missions, opts.onError) : null;
  if (tabBinding) tabSteps.started = (m) => tabBinding.stepStarted(m);
  const unbindTabs = tabBinding ?? (() => {});
  // "Watch me" learning. Its routes answer first, then the browser extension's.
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
  const fleetAgent = auxToml.fleet.agent; // R150: [fleet] agent in aux.toml
  const learn = createLearnWiring({
    controller: opts.paneController as unknown as LearnPaneController | null,
    stateDir: opts.stateDir,
    machine: opts.machine ?? (() => os.hostname()),
    // A shared skill's hidden test pane opens for an agent this node has ("overlord" on the overlord node, a minion's own default agent)
    defaultAgent: () => learnDefaultAgent({ listAgents: () => lazy.listAgents(), onError: opts.onError, configAgent: fleetAgent }),
    onStop: onLearnStop,
    // Every new learned skill is test-run right away (looked for every 2 s), never while a mission step runs on this node
    newSkillTestMs: 2_000,
    busy: () => Boolean(missions && missions.runner?.currentMission()),
    // Trials and the arrival test take the machine gate too (never during a chat turn, one background job at a time)
    backgroundBusy: skillRunnersBusy(missionBusy, bg.gate),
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
  // Exploring, recording, Watch/Learn and Learn API sessions close the machine gate
  const unbusyLearn = learn ? bg.gate.addBusy("learning", () => Boolean(learn.learningBusy?.())) : () => {};
  // The background agent is launched on demand (a CPU sampler of its process feeds the gate's load rules)
  if (opts.core) startBackground(() => nodeBackground().service?.agentPid());
  // The overlord has no change.propose bus method; its own Save goes through the same intake and review the minions' proposals do
  // (classify T1, gate re-run, change_proposed, then the owner approves in the change review). Opened on first use, same fleet.db.
  let overlordChanges: { store: FleetMemoryStore; service: ChangesService } | null = null;
  const overlordIntake = (): ChangesService["intake"] | null => {
    if (!missions || missions.role !== "overlord" || !opts.core) return null;
    if (!overlordChanges) {
      const store = new FleetMemoryStore(opts.stateDir ? (fs.mkdirSync(opts.stateDir, { recursive: true }), path.join(opts.stateDir, "fleet.db")) : ":memory:");
      const call = (method: string, params: unknown): Promise<never> =>
        opts.missionsCore?.call ? (opts.missionsCore.call(method, params) as Promise<never>) : (invoke!.invoke!(method, params as Record<string, unknown>, { timeoutMs: 30_000 }) as Promise<never>);
      const service = createChanges({
        memory: store,
        append: async (events) => void (await opts.core!.ledgerAppend(events as never)),
        core: { gateRun: (kind, ref) => call("gate.run", { kind, candidate_ref: ref }), gateReport: (r) => call("gate.report", r) },
      });
      overlordChanges = { store, service };
    }
    return overlordChanges.service.intake;
  };
  // The stopped session's calls become candidate ops, each checked once in the app's own pane, one review card in Agent Chat
  const learnOps = learn
    ? bindLearnOps({
        api: learn.api,
        page: (paneId) => (opts.paneController as unknown as LearnPaneController | null)?.get(paneId)?.page as never,
        propose: opts.proposeChange ?? proposeThroughNode({ bus: () => fleet?.busHandlers?.["change.propose"], intake: overlordIntake }),
        existing: (name) => readSkillFiles(path.join(skillsRoot(opts.stateDir!), name)),
        append: async (events) => {
          if (opts.core) await opts.core.ledgerAppend(events as never);
        },
        ...(opts.learnSleep ? { sleep: opts.learnSleep } : {}),
      })
    : null;
  const ext = learn || opts.browserExt?.http
    ? {
        handle: async (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): Promise<boolean> =>
          (learn ? await learn.http.handle(req, res) : false) ||
          (learnOps ? await learnOps.http.handle(req, res) : false) ||
          (opts.browserExt?.http ? await opts.browserExt.http.handle(req, res) : false),
      }
    : null;
  mountMissionHttp(opts.canvas, missions, ext);

  const spendReport = spendReportHandler({ core: opts.core, stateDir: opts.stateDir });
  return {
    fleet,
    missions,
    learnOps,
    handlers: { ...(fleet ? fleet.handlers : {}), ...(missions ? missions.handlers : {}), "spend.report": spendReport },
    busHandlers: { ...backgroundBusHandlers(), ...(ownerProfile ? ownerProfile.busHandlers() : {}), ...(opts.chatApprovals ? execApprovalBusHandlers(opts.chatApprovals) : {}), ...fleetWorkBusHandlers(), ...(fleet && fleet.busHandlers ? fleet.busHandlers : {}), ...(missions?.busHandlers ?? {}), "spend.report": (_agent, params) => spendReport(params) },
    async close() {
      unbusyMission();
      unbusyLearn();
      nodeBackground().service?.stop();
      unbindTabs();
      await learn?.api.stopAll("node_stop").catch(() => 0);
      learnOps?.close();
      learn?.close();
      overlordChanges?.store.db.close();
      await fleet?.close();
      await missions?.close();
      if (turns) await (await turns.catch(() => null))?.close();
    },
  };
}

export { createAuxTurns };

/** Resolves the default agent for a shared skill's hidden test pane on this node. */
export function learnDefaultAgent(o: {
  listAgents: () => Promise<string[]>;
  onError?: (err: unknown) => void;
  configAgent?: string;
}): Promise<string | undefined> {
  return nodePaneAgent({
    listAgents: async () => (await o.listAgents()).map((agent) => ({ agent })),
    onError: o.onError ?? (() => {}),
    ...(o.configAgent ? { configAgent: o.configAgent } : {}),
  });
}

/** Where the skills store keeps its skills: the shared folder when the node set one (prepareSkillsHome), else <state>/skills. */
function skillsRoot(stateDir: string): string {
  return process.env[SHARED_SKILLS_ENV] || path.join(stateDir, "skills");
}

/** The files of one skill folder (SKILL.md and ops/*.json), or null when there is no such skill yet. */
export async function readSkillFiles(dir: string): Promise<{ files: { path: string; content: string }[] } | null> {
  const out: { path: string; content: string }[] = [];
  try {
    out.push({ path: "SKILL.md", content: await fsp.readFile(path.join(dir, "SKILL.md"), "utf8") });
  } catch {
    return null;
  }
  try {
    for (const n of (await fsp.readdir(path.join(dir, "ops"))).sort()) if (n.endsWith(".json")) out.push({ path: `ops/${n}`, content: await fsp.readFile(path.join(dir, "ops", n), "utf8") });
  } catch {
    // no ops yet
  }
  return { files: out };
}

/**
 * Where the ops the owner kept go. Always the T1 change path, never straight into a skills folder:
 * a minion sends its own change.propose bus method (classify, gate, change_proposed, the overlord's review);
 * the overlord feeds its own change intake (same classify, gate re-run and change_proposed; the owner approves in the change review).
 * The files keep their skill-relative paths (SKILL.md, ops/<op>.json): classifyChange takes those for a skill candidate and the
 * approved item is adopted by writing them under skills/<name>/. The SKILL.md version is set once, by the review (ops_review.ts).
 */
export function proposeThroughNode(o: {
  bus: () => ((agent: string, params: unknown) => Promise<unknown>) | undefined;
  intake?: () => ChangesService["intake"] | null;
  node?: string;
}): LearnOpsPorts["propose"] {
  return async (c) => {
    const bus = o.bus();
    if (bus) {
      const r = (await bus("learn-api", { kind: c.kind, name: c.name, files: c.files, rationale: c.rationale })) as { ok?: boolean; proposal_id?: string; reason?: string };
      if (r?.ok) return { ok: true, message: "It goes through the usual change check before agents use it.", ...(r.proposal_id ? { proposal_id: r.proposal_id } : {}), via: "change_proposal" };
      return { ok: false, message: r?.reason ? `the change check said: ${r.reason}` : "the change check did not accept it", via: "change_proposal" };
    }
    const intake = o.intake?.();
    if (!intake) return { ok: false, message: "this machine has no change check to send it to", via: "change_proposal" };
    const proposal_id = randomUUID();
    const node = o.node ?? os.hostname();
    try {
      const rec = await intake({ from: node, envelope: { kind: "change.propose", sender: node, payload: { proposal_id, kind: c.kind, name: c.name, files: c.files, rationale: c.rationale, diff: buildDiff(c.files) } } });
      if (rec.gate.result !== "pass") {
        const bad = rec.gate.checks.filter((k) => !k.ok).map((k) => `${k.name}: ${k.detail}`).join("; ");
        return { ok: false, message: `the change check said: ${bad || "it did not pass"}`, via: "change_proposal", proposal_id };
      }
    } catch (e) {
      return { ok: false, message: `the change check said: ${(e as Error).message.replace(/^E_[A-Z_]+:\s*/, "")}`, via: "change_proposal" };
    }
    return { ok: true, message: "It passed the change check and waits for your approval in Changes; agents use it once you approve.", proposal_id, via: "change_proposal" };
  };
}
