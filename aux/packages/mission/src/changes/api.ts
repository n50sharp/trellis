// T149: GET /mission/api/changes?mission_id=&state=pending|all (spec 011 tasks.md "HTTP shapes").
// Rows come from the overlord's change_proposals store (T146) through a port; newest first.
import type http from "node:http";

export interface ChangeRow {
  proposal_id: string;
  mission_id?: string;
  task_id?: string;
  minion: string;
  tier: string;
  what: string;
  summary: { files: number; added: number; removed: number };
  gate: { result: "pass" | "fail"; checks: { name: string; ok: boolean; detail: string }[] };
  rationale: string;
  state: "pending" | "approved" | "rejected";
  decided_by?: string;
  note?: string;
  requested_at: string;
  rollout?: { minions_updated: number; minions_total: number };
}

export interface ChangesDeps {
  /** The change_proposals store (T146). */
  list(): ChangeRow[] | Promise<ChangeRow[]>;
}

export async function listChanges(deps: ChangesDeps, q: { mission_id?: string; state?: string }): Promise<{ changes: ChangeRow[] }> {
  let rows = [...(await deps.list())];
  if (q.mission_id) rows = rows.filter((r) => r.mission_id === q.mission_id);
  if (q.state !== "all") rows = rows.filter((r) => r.state === "pending");
  rows.sort((a, b) => (a.requested_at < b.requested_at ? 1 : a.requested_at > b.requested_at ? -1 : 0));
  return { changes: rows };
}

export async function handleChanges(deps: ChangesDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const u = new URL(req.url ?? "/", "http://x");
  const out = await listChanges(deps, { mission_id: u.searchParams.get("mission_id") ?? undefined, state: u.searchParams.get("state") ?? "pending" });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(out));
}
