// GET /mission/api/machines (specs/010-ops-setup/spec.md scenario 3, design decision 6;
// specs/010-ops-setup/tasks.md "HTTP shapes"). T125: joins fleet.status with the kanban projection.

import type http from "node:http";
import os from "node:os";

import { DEFAULT_HEARTBEAT_TIMEOUT_MS, type KanbanCard, type KanbanProjection } from "../kanban/project.ts";
import { sendJSON, type OpsDeps } from "./index.ts";

export type MachineRole = "overlord" | "minion";
export type MachineState = "active" | "quarantined" | "pending" | "revoked";

export interface MachineDegraded {
  what: string;
  detail: string;
}

export interface MachineCurrentTask {
  mission_id: string;
  task_id: string;
  progress: string;
  pane_id?: string;
}

export interface MachineRow {
  node_id: string;
  host: string;
  os: string;
  role: MachineRole;
  state: MachineState;
  online: boolean;
  last_seen?: string;
  heartbeat_age_ms?: number;
  outbox_depth?: number;
  degraded: MachineDegraded[];
  current?: MachineCurrentTask;
}

type RawRecord = Record<string, unknown>;

const VALID_STATES = new Set<MachineState>(["active", "quarantined", "pending", "revoked"]);

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function parseTimestampMs(v: unknown): number | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  const ms = Date.parse(v);
  // Go zero time ("0001-01-01T00:00:00Z") parses to a large negative number.
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function normalizeState(raw: unknown): MachineState {
  if (typeof raw === "string" && VALID_STATES.has(raw as MachineState)) {
    return raw as MachineState;
  }
  if (raw === "refused" || raw === "demoted") return "quarantined";
  return "active";
}

function normalizeDegraded(raw: unknown): MachineDegraded[] {
  if (!Array.isArray(raw)) return [];
  const out: MachineDegraded[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as RawRecord;
    const what = str(r.what);
    if (!what) continue;
    out.push({ what, detail: str(r.detail) ?? "" });
  }
  return out;
}

function currentFromKanban(kanban: KanbanProjection | undefined, nodeId: string): {
  ageMs: number | null;
  current?: MachineCurrentTask;
} {
  if (!kanban || typeof kanban.minionBoard !== "function") {
    return { ageMs: null };
  }
  let board = kanban.minionBoard(nodeId);
  if (board.minions.length === 0 && !nodeId.startsWith("minion:")) {
    board = kanban.minionBoard(`minion:${nodeId}`);
  }
  const ms = board.minions[0];
  const ageMs = ms?.heartbeat_age_ms ?? null;
  const taskId = ms?.current_task ?? null;
  if (!taskId) return { ageMs };

  const candidates: KanbanCard[] = [
    ...(board.columns?.in_progress ?? []),
    ...(board.columns?.assigned ?? []),
  ];
  const card = candidates.find((c) => c.task_id === taskId);
  if (!card) return { ageMs };

  const current: MachineCurrentTask = {
    mission_id: card.mission_id,
    task_id: card.task_id,
    progress: card.progress ?? "",
  };
  if (card.pane_id) current.pane_id = card.pane_id;
  return { ageMs, current };
}

function hostPlatform(): string {
  return process.platform === "win32" ? "windows" : process.platform;
}

/** Build the sorted machine rows (overlord first, then by host) from fleet.status + kanban projection. */
export function buildMachines(status: unknown, kanban: KanbanProjection | undefined, nowMs: number = Date.now()): MachineRow[] {
  const s = (status && typeof status === "object" ? status : {}) as RawRecord;
  const timeoutMs =
    typeof kanban?.heartbeatTimeoutMs === "number" && kanban.heartbeatTimeoutMs > 0
      ? kanban.heartbeatTimeoutMs
      : DEFAULT_HEARTBEAT_TIMEOUT_MS;

  const healthById = new Map<string, RawRecord>();
  if (Array.isArray(s.health)) {
    for (const h of s.health) {
      if (!h || typeof h !== "object") continue;
      const hr = h as RawRecord;
      const id = str(hr.node_id);
      if (id) healthById.set(id, hr);
    }
  }

  const overlordId = str(s.node_id) ?? "overlord";
  const overlordState = normalizeState(s.state);
  const overlordRow: MachineRow = {
    node_id: overlordId,
    host: str(s.host) ?? os.hostname(),
    os: str(s.os) ?? hostPlatform(),
    role: "overlord",
    state: overlordState,
    online: overlordState === "active",
    last_seen: new Date(nowMs).toISOString(),
    heartbeat_age_ms: 0,
    outbox_depth: num(s.outbox_depth) ?? 0,
    degraded: normalizeDegraded(s.degraded),
  };

  const rows: MachineRow[] = [overlordRow];
  const nodes = Array.isArray(s.nodes) ? s.nodes : [];

  for (const rawNode of nodes) {
    if (!rawNode || typeof rawNode !== "object") continue;
    const n = rawNode as RawRecord;
    const nodeId = str(n.node_id);
    if (!nodeId || nodeId === overlordId) continue;

    const h = healthById.get(nodeId);
    const info = (h?.info && typeof h.info === "object" ? h.info : undefined) as RawRecord | undefined;
    const state = normalizeState(n.state);
    const { ageMs: kanbanAgeMs, current } = currentFromKanban(kanban, nodeId);

    const hMs = parseTimestampMs(h?.last_seen);
    const nMs = parseTimestampMs(n.last_seen);
    let lastSeenMs: number | null =
      hMs !== null && nMs !== null ? Math.max(hMs, nMs) : (hMs ?? nMs);

    let heartbeatAgeMs: number | undefined =
      lastSeenMs !== null ? Math.max(0, nowMs - lastSeenMs) : undefined;

    if (kanbanAgeMs !== null && (heartbeatAgeMs === undefined || kanbanAgeMs < heartbeatAgeMs)) {
      heartbeatAgeMs = Math.max(0, kanbanAgeMs);
      lastSeenMs = nowMs - heartbeatAgeMs;
    }

    const online =
      state === "active" &&
      heartbeatAgeMs !== undefined &&
      heartbeatAgeMs <= timeoutMs;

    const degraded = normalizeDegraded(n.degraded);
    if (h?.state === "unhealthy" && !degraded.some((d) => d.what === "heartbeat")) {
      const missed = num(h.missed);
      degraded.push({
        what: "heartbeat",
        detail: missed !== undefined ? `${missed} missed heartbeats` : "unhealthy",
      });
    }
    if (info?.probation === true && !degraded.some((d) => d.what === "probation")) {
      degraded.push({ what: "probation", detail: "node in probation" });
    }

    const row: MachineRow = {
      node_id: nodeId,
      host: str(n.host) ?? nodeId,
      os: str(n.os) ?? "unknown",
      role: n.role === "overlord" ? "overlord" : "minion",
      state,
      online,
      degraded,
    };
    if (lastSeenMs !== null) row.last_seen = new Date(lastSeenMs).toISOString();
    if (heartbeatAgeMs !== undefined) row.heartbeat_age_ms = heartbeatAgeMs;
    const outboxDepth = num(n.outbox_depth) ?? num(info?.outbox_depth);
    if (outboxDepth !== undefined) row.outbox_depth = outboxDepth;
    if (current) row.current = current;

    rows.push(row);
  }

  rows.sort((a, b) => {
    if (a.role !== b.role) return a.role === "overlord" ? -1 : 1;
    const hc = a.host.localeCompare(b.host);
    return hc !== 0 ? hc : a.node_id.localeCompare(b.node_id);
  });

  return rows;
}

export async function handleMachines(deps: OpsDeps, _req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!deps?.kanban || typeof deps.kanban.board !== "function") {
    sendJSON(res, 501, { error: "E_UNAVAILABLE" });
    return;
  }
  try {
    const status = await deps.fleetStatus();
    const nowMs = (deps.now ?? Date.now)();
    const machines = buildMachines(status, deps.kanban, nowMs);
    sendJSON(res, 200, { machines });
  } catch (err) {
    sendJSON(res, 503, {
      error: "E_UNAVAILABLE",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
