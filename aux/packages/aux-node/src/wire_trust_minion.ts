// Minion trust-mode wiring (spec 012 design decisions 1, 3 and 4; T163). Keeps mission_id -> {mode, sop_allow} for this
// minion, seeded from the body of each claimed mission task (task.assign) and updated by the O2M mission.mode kind
// (newest seq wins), and installs ONE ModeGate on the pane controller. A mode change applies to the next act.
// The gate reads ActInfo.mission_id; an act without one (an unstamped pane) gets no mode (today's behaviour).
// D48 (v0.11.1): the same mission.mode push carries `ended: true` when the mission is done, failed or archived; the node then
// closes the mission's panes (onMissionEnded -> MissionRunner.endMission -> AppHost.closeMission).
// R73 (Cheng 30 Nov): approval is per RUN, not per act. So the pane gate allows every act and only records the mode (and the
// SOP name of a hit) on the pane_action. The mode is shown, never chosen, here.
// R197 (v1.1.1 D16, Cheng 10 Dec): the mode this wiring learns (runApprovals.setMissionMode, from a task body or the newest
// mission.mode push; the main machine's own minion through feedLocalMode) is what the runner's ONE gate reads before every
// step (mission/src/runner/run.ts #modeOf): Apprentice asks before every step, Operator once at the start of the run,
// Supervisor never. A push mid-run applies from the next step.
import type { ActInfo, ModeDecision, ModeGate } from "../../pane/src/index.ts";
import type { Mode, SopEntry } from "../../pane/src/controller/trust.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { sopMatch } from "../../skills/src/sop.ts";
import type { FleetCorePort } from "./fleet.ts";

export type Disposer = () => void | Promise<void>;

export interface TrustMinionDeps {
  port: FleetCorePort;
  /** The A10 pane controller of this node (null when the node has no panes). */
  paneController: { setModeGate?(gate: ModeGate | null): void } | null | undefined;
  onError: (err: unknown) => void;
}

interface MissionMode {
  mode: Mode;
  sop_allow: SopEntry[];
  seq: number;
}

const MODES = new Set(["advisor", "operator", "supervisor"]);
const isMode = (v: unknown): v is Mode => typeof v === "string" && MODES.has(v);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const entries = (v: unknown): SopEntry[] => (Array.isArray(v) ? (v as SopEntry[]) : []);

/** Deliveries of the node's own mission modes (no fleet message reaches a node from itself): the overlord's main-machine path feeds them here. */
const localFeeds = new Set<(kind: string, payload: unknown) => void>();
export function feedLocalMode(kind: "task.assign" | "mission.mode", payload: unknown): void {
  for (const f of localFeeds) f(kind, payload);
}

/**
 * D48: who wants to know that a mission ended (the mission.mode push with `ended: true`) or changed its mode. The mission runner of
 * this node registers here (missions.ts localMissionRunner): it closes the mission's panes and forgets its approval.
 */
const endHandlers = new Set<(mission_id: string) => unknown>();
const modeHandlers = new Set<(mission_id: string, mode: string) => unknown>();
export function onMissionEnded(h: (mission_id: string) => unknown): Disposer {
  endHandlers.add(h);
  return () => void endHandlers.delete(h);
}
export function onMissionMode(h: (mission_id: string, mode: string) => unknown): Disposer {
  modeHandlers.add(h);
  return () => void modeHandlers.delete(h);
}

export function wireTrustMinion(deps: TrustMinionDeps & { local?: boolean }): Disposer {
  const modes = new Map<string, MissionMode>();

  const set = (missionId: unknown, mode: unknown, sopAllow: unknown, seq: number): void => {
    if (typeof missionId !== "string" || !missionId || !isMode(mode)) return;
    const cur = modes.get(missionId);
    if (cur && seq < cur.seq) return;
    modes.set(missionId, { mode, sop_allow: entries(sopAllow), seq });
    runApprovals.setMissionMode(missionId, mode);
    for (const h of modeHandlers) {
      try {
        void Promise.resolve(h(missionId, mode)).catch(deps.onError);
      } catch (err) {
        deps.onError(err);
      }
    }
  };

  const gate: ModeGate = (act: ActInfo): ModeDecision => {
    const m = act.mission_id ? modes.get(act.mission_id) : undefined;
    if (!m) return { decision: "allow", rule: "no_mode" };
    if (!act.state_changing) return { decision: "allow", rule: "read_only", mode: m.mode };
    // Entries carry their SOP's name (mission/src/trust/modes.ts tagged), so a hit is ruled "sop:<name>".
    const groups = new Map<string, SopEntry[]>();
    for (const e of m.sop_allow) {
      const name = typeof (e as { sop?: unknown }).sop === "string" && (e as { sop: string }).sop ? (e as { sop: string }).sop : "task";
      groups.set(name, [...(groups.get(name) ?? []), e]);
    }
    const sop = sopMatch([...groups].map(([name, allow]) => ({ name, allow })), act);
    return { decision: "allow", rule: sop.hit && sop.sop ? `sop:${sop.sop}` : `mode_${m.mode}`, mode: m.mode };
  };

  const deliver = (kind: string, payload: unknown): void => {
    try {
      const p = obj(payload);
      if (!p) return;
      if (kind === "mission.mode") {
        // D48: the overlord says the mission ended (done, failed or archived): its panes on this machine close. No new fleet kind: the same push.
        if (p.ended === true && typeof p.mission_id === "string" && p.mission_id) {
          modes.delete(p.mission_id);
          for (const h of endHandlers) {
            try {
              void Promise.resolve(h(p.mission_id)).catch(deps.onError);
            } catch (err) {
              deps.onError(err);
            }
          }
          return;
        }
        set(p.mission_id, p.mode, p.sop_allow, typeof p.seq === "number" ? p.seq : 0);
        return;
      }
      let raw: unknown = p.body;
      if (typeof raw === "string") raw = JSON.parse(raw);
      const body = obj(raw);
      if (body) set(p.mission_id, body.mode, body.sop_allow, 0);
    } catch (err) {
      deps.onError(err);
    }
  };
  const unsub = deps.port.subscribe(["task.assign", "mission.mode"], (d) => deliver(d.envelope.kind, d.envelope.payload));
  if (deps.local) localFeeds.add(deliver);

  deps.paneController?.setModeGate?.(gate);
  return () => {
    unsub();
    localFeeds.delete(deliver);
    deps.paneController?.setModeGate?.(null);
  };
}
