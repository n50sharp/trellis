// Offline minion → degraded task, blocked mission (T114; spec 009 design decisions 6 and 10, "Not in this epic's first
// slice": orphan mode E26, no live re-plan; E18-S02 heartbeat). A minion that misses 3 heartbeats is offline: its
// `running` mission tasks show degraded (kanban In progress badge) and a `running` mission goes `blocked` with reason
// `minion_offline`. When every one of its minions is back the mission returns to `running`. A mission blocked for any
// other reason is left alone. Pure: the caller feeds heartbeats and task state, and appends the returned moves as
// `mission_state_change` events.
import { canTransition, type MissionState } from "./store/states.ts";

/** E18-S02 heartbeat interval (the kanban's 30 s offline default is 3 of these). */
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const MISSED_HEARTBEATS = 3;
export const REASON_OFFLINE = "minion_offline";
export const REASON_ONLINE = "minion_online";

export interface DegradedInput {
  /** Mission tasks with their E31 state and the minion running them (`minion:<id>` or a bare node id). */
  tasks: { task_id: string; mission_id: string; state: string; minion: string }[];
  /** Node id → last heartbeat (or task activity) in ms since epoch. */
  lastSeen: Record<string, number | undefined>;
  /** Current mission state and, when blocked, why. */
  missions: Record<string, { state: MissionState; reason?: string }>;
  /**
   * R157: the machines (node ids) each mission's steps use. Only these can block the mission: a task on any other machine (a clean-up task waiting on
   * a machine the plan never uses) is not shown degraded and never blocks it. A mission missing here is not limited (every machine of its running tasks counts).
   */
  used?: Record<string, readonly string[]>;
  now: number;
  intervalMs?: number;
}

export interface DegradedTask { task_id: string; mission_id: string; minion: string; degraded: boolean }
export interface MissionMove { mission_id: string; from: MissionState; to: MissionState; reason: string }

export function minionOffline(lastSeen: number | undefined, now: number, intervalMs = HEARTBEAT_INTERVAL_MS): boolean {
  return lastSeen === undefined || now - lastSeen > MISSED_HEARTBEATS * intervalMs;
}

const nodeId = (m: string) => (m.startsWith("minion:") ? m.slice("minion:".length) : m);

export function degraded(input: DegradedInput): { tasks: DegradedTask[]; missions: MissionMove[] } {
  const tasks = input.tasks.map((t) => {
    const minion = nodeId(t.minion);
    const used = input.used?.[t.mission_id];
    const off = t.state === "running" && (!used || used.includes(minion)) && minionOffline(input.lastSeen[minion], input.now, input.intervalMs);
    return { task_id: t.task_id, mission_id: t.mission_id, minion, degraded: off };
  });
  const hit = new Set(tasks.filter((t) => t.degraded).map((t) => t.mission_id));
  const missions: MissionMove[] = [];
  for (const [id, m] of Object.entries(input.missions)) {
    if (hit.has(id) && m.state === "running" && canTransition("running", "blocked")) {
      missions.push({ mission_id: id, from: "running", to: "blocked", reason: REASON_OFFLINE });
    } else if (!hit.has(id) && m.state === "blocked" && m.reason === REASON_OFFLINE) {
      missions.push({ mission_id: id, from: "blocked", to: "running", reason: REASON_ONLINE });
    }
  }
  return { tasks, missions };
}
