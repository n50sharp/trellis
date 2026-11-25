// Overlord fleet memory store: versioned items in fleet.db (spec 011 design decision 4, T140).
// Specification references:
// - docs/spec/05-design.md section 3.5 (fleet_memory table), docs/spec/03-architecture.md 6.6 and A9
// - specs/011-mission-changes-code/tasks.md 'Contracts' (memory.items item shape)
//
// Items are append-only and never deleted; a newer item may supersede an older one. The version is monotonic across
// the whole store (one counter, not one per item).

import { DatabaseSync } from "node:sqlite";

export interface FleetMemoryItem {
  item_id: string;
  version: number;
  kind: "lesson" | "skill";
  text?: string;
  skill?: { name: string; files: { path: string; content: string }[] };
  proposal_id: string;
  approved_by: string;
  valid_from: string;
  supersedes?: string;
}

export interface ProposalRow {
  proposal_id: string;
  state: "pending" | "accepted" | "rejected";
  reason: string;
}

const SQL = `
CREATE TABLE IF NOT EXISTS fleet_memory_migrations (
  schema_version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fleet_memory (
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('lesson','skill')),
  text TEXT,
  files_json TEXT,
  source_node TEXT NOT NULL DEFAULT '',
  proposal_id TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  supersedes TEXT,
  PRIMARY KEY (item_id, version)
);
CREATE TABLE IF NOT EXISTS fleet_memory_proposals (
  proposal_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('pending','accepted','rejected')),
  reason TEXT NOT NULL DEFAULT ''
);
`;

export const FLEET_MEMORY_SCHEMA_VERSION = 1;

export interface AppendInput {
  item_id: string;
  kind: "lesson" | "skill";
  text?: string;
  skill?: FleetMemoryItem["skill"];
  source_node?: string;
  proposal_id: string;
  approved_by: string;
  valid_from: string;
  supersedes?: string;
}

export class FleetMemoryStore {
  readonly db: DatabaseSync;

  /** `target` is a path, ":memory:" or the DatabaseSync shared with the rest of fleet.db. */
  constructor(target: string | DatabaseSync) {
    this.db = typeof target === "string" ? new DatabaseSync(target) : target;
    this.db.exec(SQL);
    this.db
      .prepare("INSERT OR IGNORE INTO fleet_memory_migrations (schema_version, applied_at) VALUES (?, ?)")
      .run(FLEET_MEMORY_SCHEMA_VERSION, new Date().toISOString());
  }

  /** Highest version assigned so far (0 when empty). */
  currentVersion(): number {
    const r = this.db.prepare("SELECT MAX(version) AS v FROM fleet_memory").get() as { v: number | null };
    return r.v ?? 0;
  }

  /** The version the next accepted item gets. */
  nextVersion(): number {
    return this.currentVersion() + 1;
  }

  /** Appends an item at the next version and returns it. */
  append(input: AppendInput): FleetMemoryItem {
    const version = this.nextVersion();
    const files = input.skill ? JSON.stringify(input.skill) : null;
    this.db
      .prepare(
        `INSERT INTO fleet_memory (item_id, version, kind, text, files_json, source_node, proposal_id, approved_by, valid_from, supersedes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.item_id,
        version,
        input.kind,
        input.text ?? null,
        files,
        input.source_node ?? "",
        input.proposal_id,
        input.approved_by,
        input.valid_from,
        input.supersedes ?? null,
      );
    return this.rowItem(this.db.prepare("SELECT * FROM fleet_memory WHERE version = ?").get(version) as Row);
  }

  /** Items with version > `version`, ordered by version (at most `limit` when given). */
  since(version: number, limit?: number): FleetMemoryItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM fleet_memory WHERE version > ? ORDER BY version ASC${limit ? " LIMIT ?" : ""}`)
      .all(...(limit ? [version, limit] : [version])) as Row[];
    return rows.map((r) => this.rowItem(r));
  }

  /** A live (not superseded) item with exactly this text, if any. */
  findLiveByText(text: string): FleetMemoryItem | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM fleet_memory m WHERE m.text = ?
           AND NOT EXISTS (SELECT 1 FROM fleet_memory s WHERE s.supersedes = m.item_id AND s.version > m.version)
         ORDER BY m.version DESC LIMIT 1`,
      )
      .get(text) as Row | undefined;
    return r ? this.rowItem(r) : undefined;
  }

  proposal(proposal_id: string): ProposalRow | undefined {
    const r = this.db.prepare("SELECT * FROM fleet_memory_proposals WHERE proposal_id = ?").get(proposal_id) as ProposalRow | undefined;
    return r ? { ...r } : undefined;
  }

  setProposal(proposal_id: string, state: ProposalRow["state"], reason = ""): void {
    this.db
      .prepare(
        `INSERT INTO fleet_memory_proposals (proposal_id, state, reason) VALUES (?, ?, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET state = excluded.state, reason = excluded.reason`,
      )
      .run(proposal_id, state, reason);
  }

  private rowItem(r: Row): FleetMemoryItem {
    const item: FleetMemoryItem = {
      item_id: r.item_id,
      version: r.version,
      kind: r.kind,
      proposal_id: r.proposal_id,
      approved_by: r.approved_by,
      valid_from: r.valid_from,
    };
    if (r.text !== null) item.text = r.text;
    if (r.files_json) item.skill = JSON.parse(r.files_json) as FleetMemoryItem["skill"];
    if (r.supersedes) item.supersedes = r.supersedes;
    return item;
  }
}

interface Row {
  item_id: string;
  version: number;
  kind: "lesson" | "skill";
  text: string | null;
  files_json: string | null;
  source_node: string;
  proposal_id: string;
  approved_by: string;
  valid_from: string;
  supersedes: string | null;
}
