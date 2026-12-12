// Minion mission runner: ports and payload types (specs/009-missions/spec.md design decisions 2, 3, 9 and 10;
// scenario 3; spec 008 decisions 1 and 7: the agent drives apps only through the A10 controller and the pane tools).
// The runner never talks to a socket, a browser or the agent loop itself: every surface is an injected port so
// aux-node wires the real pane controller / desktop and the agent runtime, and tests use fakes.

import type { minion } from "@trellis/fleet";

export type TaskAssign = minion.TaskAssign;

/** A mission task's app record (decision 2): a web origin or a desktop launch command; never a fixed app. */
export type RunnerApp =
  | { app_id: string; source: "web"; origin: string; name?: string }
  | { app_id: string; source: "desktop"; command: string; name?: string };

/** What the runner needs from A10: open a canvas (web pane or virtual desktop, one viewer) and close it. */
export interface AppHost {
  open(p: {
    agentId: string;
    sessionId: string;
    source: "web" | "desktop";
    /** web: the app origin. */
    url?: string;
    /** desktop: the launch command run on the virtual desktop. */
    command?: string;
    /** Stamped on every pane_action appended for this canvas (decision 9). */
    mission_id: string;
    task_id: string;
  }): Promise<{
    pane_id: string;
    /** A desktop app's window, as desktop_snapshot / desktop_act take it. */
    window_query?: { name: string; process?: string };
    /** The pane is a tab the owner attached in their own browser (used, not copied; never closed by the mission). */
    attached?: boolean;
  }>;
  close(pane_id: string): Promise<void>;
  /**
   * A clean-up step the owner wrote closes every app THIS mission opened on this machine (the panes its tasks opened and
   * the ones their agents opened in those turns, `sessions`); returns the closed pane ids. Panes that were open before the
   * run (an owner-opened app, an attached tab) are never in the list. Nothing else ever closes a mission's apps.
   */
  closeMission?(p: { mission_id: string; sessions: Array<{ agent: string; session_id: string }> }): Promise<string[]>;
  /** true while the pane is still open; a reused pane the owner closed meanwhile is opened again. Absent: assumed open. */
  isOpen?(pane_id: string): boolean;
  /**
   * The pane of the tab the owner attached for this web app (same origin) right now, else undefined. The runner no longer
   * switches a running mission to it (the pane chosen at the mission's start is kept); host.open picks a free attached tab at the start.
   */
  attachedTab?(url: string): string | undefined;
  /**
   * The open panes THIS mission has on this machine (the panes its tasks opened and the ones its agents opened in `sessions`),
   * `app` = the web origin or the desktop command. The agent is told about them so it reuses a pane instead of opening another.
   */
  openPanes?(p: { mission_id: string; sessions: Array<{ agent: string; session_id: string }> }): Array<{ pane_id: string; app: string }>;
  /**
   * Holds the pane for the mission (one session per tab) before a later step reuses it; false when another live session (another
   * mission, a chat session, an exploring run) holds it now: the step then opens its own. Absent: always true.
   */
  hold?(p: { pane_id: string; mission_id: string }): boolean;
  /** The mission's session on this machine is over (its task here ended, stopped or failed, or the mission ended): its panes are free. */
  release?(p: { mission_id: string }): void;
}

/** One agent step (a tool batch) as the agent loop reports it. */
export interface AgentStep {
  /** Tool names called in the batch. */
  tools?: string[];
  /** Plain words: what the step did. */
  summary: string;
  /** What the tool call did, in plain words (what it clicked, typed or ran, with which inputs). */
  action?: string;
  /** What came of it, in plain words ("ok: ...", "failed: ..."). */
  outcome?: string;
  /** false when the tool call failed. */
  ok?: boolean;
}

/** A steer, appended by the agent loop as event kind `steer` {text, by} after the current tool batch. */
export interface Steer {
  text: string;
  by: string;
}

/** I/O the runner gives the agent loop for one mission turn. */
export interface TurnIO {
  /** Called after each tool batch; returns the steers to append (event kind steer) before the next model call. */
  step(s: AgentStep): Promise<Steer[]>;
  signal?: AbortSignal;
}

export interface MissionTurnRequest {
  agent: string;
  session_id: string;
  turn_id: string;
  text: string;
  trigger: string;
  model?: string;
  skills?: string[];
  /** Tool names given to the agent for this turn: pane_* plus mission_finding. */
  tools: string[];
  pane_id: string;
  mission_id: string;
  task_id: string;
  /** This turn's time limit in seconds (about 10 minutes per owner step, at most 60); none keeps the agent's own limit. */
  wall_s?: number;
}

export interface MissionTurnOutcome {
  /** end | cancelled | error | app_crash | approval_expired | any aux-api turn.run stop_reason. */
  stop_reason: string;
  text?: string;
  /** Set when a step needs a tool the agent lacks: the need in plain words (change-proposal input). */
  capability_gap?: string;
  /** Free-form detail for a failure. */
  detail?: string;
}

/** Port to the agent runtime for mission turns (tools + step reporting + steer). */
export interface MissionAgentPort {
  runTurn(req: MissionTurnRequest, io: TurnIO): Promise<MissionTurnOutcome>;
  /** Warms `session_id` on `agent` (session.warm) when a mission task arrives. */
  warmSession?(agent: string, session_id: string): Promise<void>;
}

/** `task.steer` payload (O2M, spec 009 O10a): owner text for a minion's task. */
export interface TaskSteer {
  task_id: string;
  text: string;
  by: string;
}
