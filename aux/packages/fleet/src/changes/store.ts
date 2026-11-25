// Overlord change record: the change_proposals table in fleet.db (spec 011 design decision 3, T146).
// Specification references: specs/011-mission-changes-code/tasks.md 'Contracts' (change.propose payload),
// docs/spec/03-architecture.md 6.4 (T1 artifacts: approved, recorded in fleet memory, adopted by pull).
import { DatabaseSync } from "node:sqlite";

export interface ChangeFile {
  path: string;
  content: string;
}
export interface GateView {
  result: "pass" | "fail";
  checks: { name: string; ok: boolean; detail: string }[];
  /** What the minion reported (kept next to the overlord's own re-run, never trusted). */
  minion?: unknown;
}
export interface ChangeSummary {
  files: number;
  added: number;
  removed: number;
}
export interface ChangeRecord {
  proposal_id: string;
  mission_id?: string;
  task_id?: string;
  minion: string;
  tier: string;
  kind: string;
  name: string;
  files: ChangeFile[];
  diff: string;
  rationale: string;
  summary: ChangeSummary;
  gate: GateView;
  state: "pending" | "approved" | "rejected";
  decided_by?: string;
  note?: string;
  requested_at: string;
  decided_at?: string;
}

const SQL = `
CREATE TABLE IF NOT EXISTS change_proposals (
  proposal_id TEXT PRIMARY KEY,
  mission_id TEXT,
  task_id TEXT,
  minion TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  files_json TEXT NOT NULL,
  diff TEXT NOT NULL DEFAULT '',
  rationale TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  gate_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','approved','rejected')),
  decided_by TEXT,
  note TEXT,
  requested_at TEXT NOT NULL,
  decided_at TEXT
);
`;

type Row = Record<string, unknown>;

export class ChangeStore {
  readonly db: DatabaseSync;
  constructor(target: string | DatabaseSync) {
    this.db = typeof target === "string" ? new DatabaseSync(target) : target;
    this.db.exec(SQL);
  }

  insert(r: ChangeRecord): void {
    this.db
      .prepare(
        `INSERT INTO change_proposals (proposal_id, mission_id, task_id, minion, tier, kind, name, files_json, diff, rationale, summary, gate_json, state, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        r.proposal_id,
        r.mission_id ?? null,
        r.task_id ?? null,
        r.minion,
        r.tier,
        r.kind,
        r.name,
        JSON.stringify(r.files),
        r.diff,
        r.rationale,
        JSON.stringify(r.summary),
        JSON.stringify(r.gate),
        r.requested_at,
      );
  }

  get(proposal_id: string): ChangeRecord | undefined {
    const r = this.db.prepare("SELECT * FROM change_proposals WHERE proposal_id = ?").get(proposal_id) as Row | undefined;
    return r ? rowRecord(r) : undefined;
  }

  /** Newest first. */
  list(f: { mission_id?: string; state?: "pending" | "approved" | "rejected" } = {}): ChangeRecord[] {
    const rows = this.db.prepare("SELECT * FROM change_proposals ORDER BY requested_at DESC, rowid DESC").all() as Row[];
    return rows
      .map(rowRecord)
      .filter((c) => (f.mission_id ? c.mission_id === f.mission_id : true) && (f.state ? c.state === f.state : true));
  }

  decide(proposal_id: string, state: "approved" | "rejected", decided_by: string, note: string | undefined, at: string): void {
    this.db
      .prepare("UPDATE change_proposals SET state = ?, decided_by = ?, note = ?, decided_at = ? WHERE proposal_id = ?")
      .run(state, decided_by, note ?? null, at, proposal_id);
  }
}

function rowRecord(r: Row): ChangeRecord {
  const out: ChangeRecord = {
    proposal_id: r.proposal_id as string,
    minion: r.minion as string,
    tier: r.tier as string,
    kind: r.kind as string,
    name: r.name as string,
    files: JSON.parse(r.files_json as string),
    diff: r.diff as string,
    rationale: r.rationale as string,
    summary: JSON.parse(r.summary as string),
    gate: JSON.parse(r.gate_json as string),
    state: r.state as ChangeRecord["state"],
    requested_at: r.requested_at as string,
  };
  if (r.mission_id) out.mission_id = r.mission_id as string;
  if (r.task_id) out.task_id = r.task_id as string;
  if (r.decided_by) out.decided_by = r.decided_by as string;
  if (r.note) out.note = r.note as string;
  if (r.decided_at) out.decided_at = r.decided_at as string;
  return out;
}
