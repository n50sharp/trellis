// Card t_9ecd4077: the planner may assign a step to the main machine. fleet.status lists the minions only, so a plan
// that named the overlord ("on the main machine", its hostname) was refused as "not an online minion" and the repair
// turn moved the step onto a minion. The planning context gets one more row for the overlord when it has a pane
// controller; capabilities name it ("main-machine", "host:<hostname>") so the planning prompt line shows what it is.
// Only planning sees this row: dispatch (fleet.ts minionDirectory) keeps reading the real fleet.status.
import os from "node:os";

export interface SelfRowOpts {
  /** The overlord's real node id (fleet.status node_id, else core.hello). */
  selfId?: string;
  host?: string;
  hasPanes: boolean;
}

export function withOverlordRow(status: unknown, o: SelfRowOpts): unknown {
  const s = (status && typeof status === "object" ? status : {}) as Record<string, unknown>;
  const id = (typeof s.node_id === "string" && s.node_id) || o.selfId || "";
  if (!o.hasPanes || !id) return status;
  const nodes = Array.isArray(s.nodes) ? (s.nodes as Array<Record<string, unknown>>) : [];
  if (nodes.some((n) => n?.node_id === id)) return status;
  const host = o.host ?? os.hostname();
  const row = { node_id: id, role: "overlord", state: "active", scopes: ["work"], capabilities: ["main-machine", "pane", ...(host ? [`host:${host}`] : [])], pane_apps: [] };
  return { ...s, nodes: [...nodes, row] };
}

/** fleet.status for planning: the same call plus the overlord row. */
export function planningFleetStatus(deps: {
  fleetStatus: () => Promise<unknown>;
  hello: () => Promise<unknown>;
  hasPanes: () => boolean;
  host?: string;
}): () => Promise<unknown> {
  return async () => {
    const status = await deps.fleetStatus();
    if (!deps.hasPanes()) return status;
    const hello = (await Promise.resolve(deps.hello()).catch(() => undefined)) as { node_id?: string } | undefined;
    return withOverlordRow(status, { ...(hello?.node_id ? { selfId: hello.node_id } : {}), hasPanes: true, ...(deps.host ? { host: deps.host } : {}) });
  };
}
